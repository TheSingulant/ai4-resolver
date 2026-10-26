/* Private local-only CSV explorer. No fetch, storage, analytics beacons or wallet actions. */
const $ = id => document.getElementById(id);
const required = ["name","network","token_id","mint_time_utc","mint_tx_hash","mint_to","current_owner"];
let records = [], filtered = [], page = 0;
const PAGE_SIZE = 25;
const namePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ai4$/;
function parseCsv(text) {
  const rows=[]; let row=[], field="", quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'&&text[i+1]==='"'){field+='"';i++;}
      else if(c==='"') quoted=false;
      else field+=c;
    } else if(c==='"'){if(field)throw Error("Unexpected CSV quote");quoted=true;}
    else if(c===','){row.push(field);field="";}
    else if(c==='\n'||c==='\r'){
      if(c==='\r'&&text[i+1]==='\n')i++;
      row.push(field);if(row.some(Boolean))rows.push(row);row=[];field="";
    }else field+=c;
  }
  if(quoted)throw Error("Unclosed CSV quote");
  if(field||row.length){row.push(field);rows.push(row);}
  return rows;
}
function validate(text) {
  const [headers,...rows]=parseCsv(text);
  if(!headers)throw Error("Empty CSV");
  const indices=required.map(key=>{
    const i=headers.indexOf(key);
    if(i<0||headers.lastIndexOf(key)!==i)throw Error("Missing or duplicate column: "+key);
    return i;
  });
  const seen=new Set();
  return rows.map((fields,index)=>{
    if(fields.length!==headers.length)throw Error("Column mismatch on row "+(index+2));
    const row=Object.fromEntries(required.map((key,i)=>[key,fields[indices[i]]]));
    if(!namePattern.test(row.name)||row.network!=="polygon"||!/^\d+$/.test(row.token_id)||
      !/^0x[a-fA-F0-9]{64}$/.test(row.mint_tx_hash)||
      !/^0x[a-fA-F0-9]{40}$/.test(row.mint_to)||
      !/^0x[a-fA-F0-9]{40}$/.test(row.current_owner)||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(row.mint_time_utc)||
      !Number.isFinite(Date.parse(row.mint_time_utc)))throw Error("Invalid record on row "+(index+2));
    if(seen.has(row.token_id))throw Error("Duplicate token on row "+(index+2));
    seen.add(row.token_id);
    return row;
  });
}
function cell(tr,value) {const td=document.createElement("td");td.textContent=value;tr.append(td);return td;}
function renderRows(){
  const tbody=$("rows");tbody.replaceChildren();
  const start=page*PAGE_SIZE;
  for(const r of filtered.slice(start,start+PAGE_SIZE)){
    const tr=document.createElement("tr");
    cell(tr,r.name);cell(tr,r.mint_time_utc.slice(0,10));
    const td=document.createElement("td");
    const link=document.createElement("a");
    link.href="https://polygonscan.com/tx/"+r.mint_tx_hash;
    link.target="_blank";link.rel="noopener noreferrer";
    link.textContent=r.mint_tx_hash.slice(0,12)+"…";
    td.append(link);tr.append(td);
    cell(tr,r.current_owner.slice(0,12)+"…");tbody.append(tr);
  }
  const pages=Math.ceil(filtered.length/PAGE_SIZE);
  $("matches").textContent=filtered.length+" matching names";
  $("page").textContent=pages?"Page "+(page+1)+" of "+pages:"No results";
  $("previous").disabled=page===0;$("next").disabled=page+1>=pages;
}
function render(){
  $("total").textContent=records.length.toLocaleString();
  $("holders").textContent=new Set(records.map(r=>r.current_owner.toLowerCase())).size.toLocaleString();
  const original=records.filter(r=>r.mint_to.toLowerCase()===r.current_owner.toLowerCase()).length;
  $("retention").textContent=records.length?(100*original/records.length).toFixed(1)+"%":"—";
  const counts=new Map();
  for(const r of records){const month=r.mint_time_utc.slice(0,7);counts.set(month,(counts.get(month)||0)+1);}
  const max=Math.max(1,...counts.values()),chart=$("chart");chart.replaceChildren();
  for(const [month,count] of [...counts].sort(([a],[b])=>a.localeCompare(b))){
    const line=document.createElement("div");line.className="barrow";
    const label=document.createElement("span");label.textContent=month;
    const track=document.createElement("div");track.className="track";
    const fill=document.createElement("div");fill.className="fill";fill.style.width=(100*count/max)+"%";
    track.append(fill);const value=document.createElement("span");value.textContent=String(count);
    line.append(label,track,value);chart.append(line);
  }
  filter();$("content").hidden=false;
}
function filter(){const q=$("search").value.trim().toLowerCase();filtered=records.filter(r=>r.name.includes(q));page=0;renderRows();}
$("csv").addEventListener("change",async event=>{
  $("content").hidden=true;records=[];filtered=[];
  const file=event.target.files?.[0];if(!file)return;
  if(file.size>5_000_000){$("status").textContent="CSV exceeds the 5 MB local preview limit.";return;}
  try{
    const parsed=validate(await file.text());
    records=parsed;
    $("status").textContent="Loaded "+parsed.length+" locally validated names. No data was uploaded.";
    render();
  }catch(error){$("status").textContent="Import failed: "+(error instanceof Error?error.message:"Unknown error");}
});
$("search").addEventListener("input",filter);
$("previous").addEventListener("click",()=>{if(page>0){page--;renderRows();}});
$("next").addEventListener("click",()=>{if((page+1)*PAGE_SIZE<filtered.length){page++;renderRows();}});
