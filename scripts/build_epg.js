import fs from "node:fs/promises";
import { gzipSync } from "node:zlib";

const API = "https://ottcache.dof6.com/movistarplus/webplayer/OTT";
const API_PARAMS = "mdrm=true&tlsstream=true&demarcation=18&version=8";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const TZ = "Europe/Madrid";
const DAYS = 3;
const CONCURRENCY = 8;

const esc = v => String(v ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&apos;");
const slug = v => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,".").replace(/^\.|\.$/g,"");
const asArray = v => Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : Array.isArray(v?.channels) ? v.channels : [];
const toEpoch = v => {
  if (typeof v === "number" || (typeof v === "string" && /^\d{9,13}$/.test(v))) {
    const n = Number(v); return n > 1e12 ? Math.floor(n/1000) : Math.floor(n);
  }
  const n = Date.parse(v); return Number.isNaN(n) ? NaN : Math.floor(n/1000);
};
const stamp = v => {
  const n = toEpoch(v); if (!Number.isFinite(n)) return null;
  const d = new Date(n*1000), p = x => String(x).padStart(2,"0");
  return String(d.getUTCFullYear())+p(d.getUTCMonth()+1)+p(d.getUTCDate())+p(d.getUTCHours())+p(d.getUTCMinutes())+p(d.getUTCSeconds())+" +0000";
};
const madridDate = (date) => new Intl.DateTimeFormat("en-CA",{timeZone:TZ,year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
const addDays = (iso, n) => { const d = new Date(iso+"T12:00:00Z"); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
async function getJson(url) {
  const r = await fetch(url,{headers:{accept:"application/json, text/plain, */*", "user-agent":USER_AGENT, referer:"https://www.movistarplus.es/programacion-tv"},signal:AbortSignal.timeout(30000)});
  if (!r.ok) throw new Error("HTTP "+r.status+" al consultar "+new URL(url).pathname);
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error("La API devolvió una respuesta que no es JSON"); }
}
async function pool(items, limit, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{ while(true){const i=next++;if(i>=items.length)return;out[i]=await fn(items[i],i);} }));
  return out;
}
function imageUrl(v) {
  if (typeof v === "string") return /^https?:\/\//i.test(v) ? v : "";
  if (Array.isArray(v)) return imageUrl(v[0]);
  return imageUrl(v?.uri ?? v?.url ?? v?.Url ?? "");
}
async function collect() {
  const channelUrl = API+"/contents/channels?"+API_PARAMS;
  const channelData = await getJson(channelUrl);
  const rawChannels = asArray(channelData);
  if (!rawChannels.length) throw new Error("La API no devolvió un catálogo de canales");
  const seen = new Set();
  const channels = rawChannels.map(c => {
    const name = c.Nombre ?? c.NombreCanal ?? c.name ?? "";
    const siteId = c.CodCadenaTv ?? c.Codigo ?? c.id ?? "";
    if (!name || !siteId) return null;
    const base = slug(name) || slug(siteId);
    let id = "movistar.es."+base, suffix = 2;
    while (seen.has(id)) id = "movistar.es."+base+"."+suffix++;
    seen.add(id);
    return {id,siteId:String(siteId),name,icon:imageUrl(c.Logo ?? c.Logos?.[0]?.uri ?? c.logos?.[0]?.url)};
  }).filter(Boolean);
  if (!channels.length) throw new Error("No se pudieron normalizar los canales de la API");
  const firstDate = madridDate(new Date());
  const tasks = channels.flatMap(channel => Array.from({length:DAYS},(_,day)=>({channel,date:addDays(firstDate,day)})));
  const rows = await pool(tasks,CONCURRENCY,async task=>{
    const from = task.date+"T00:00:00";
    const url = API+"/epg?from="+encodeURIComponent(from)+"&span=1&channel="+encodeURIComponent(task.channel.siteId)+"&"+API_PARAMS;
    const data = await getJson(url);
    const items = Array.isArray(data) ? data : Array.isArray(data?.Programas) ? data.Programas : Array.isArray(data?.programs) ? data.programs : [];
    return items.map(x=>{
      const startRaw = x.FechaHoraInicio ?? x.start ?? x.Start;
      const stopRaw = x.FechaHoraFin ?? x.stop ?? x.End;
      const start = stamp(startRaw), stop = stamp(stopRaw);
      if (!start || !stop || toEpoch(stopRaw)<=toEpoch(startRaw)) return null;
      return {channel:task.channel.id,start,stop,title:x.Titulo ?? x.title ?? x.Title ?? "Sin título",desc:x.Resena ?? x.Descripcion ?? x.description ?? x.Description ?? "",icon:imageUrl(x.Imagen ?? x.image ?? x.icon)};
    }).filter(Boolean);
  });
  const programs = rows.flat();
  if (!programs.length) throw new Error("La API no devolvió programación");
  const channelCoverage = new Set(programs.map(p=>p.channel)).size;
  if (channelCoverage < Math.max(1,Math.floor(channels.length*0.5))) throw new Error("Cobertura insuficiente: programación para "+channelCoverage+" de "+channels.length+" canales");
  const unique = new Map();
  for (const p of programs) unique.set([p.channel,p.start,p.stop,p.title].join("|"),p);
  return {channels,programs:[...unique.values()],duplicates:programs.length-unique.size,firstDate};
}
const channelXml = c => '  <channel id="'+esc(c.id)+'">\n    <display-name>'+esc(c.name)+'</display-name>\n'+(c.icon?'    <icon src="'+esc(c.icon)+'" />\n':'')+'  </channel>';
const programmeXml = p => '  <programme start="'+p.start+'" stop="'+p.stop+'" channel="'+esc(p.channel)+'">\n    <title lang="es">'+esc(p.title)+'</title>\n'+(p.desc?'    <desc lang="es">'+esc(p.desc)+'</desc>\n':'')+(p.icon?'    <icon src="'+esc(p.icon)+'" />\n':'')+'  </programme>';
await fs.mkdir("dist",{recursive:true});
let result, status="actualizado", error=null;
try { result=await collect(); }
catch(e) {
  error=e.message; console.error("Extracción fallida:",error);
  const previousUrl="https://raw.githubusercontent.com/ottlat/mov.es/gh-pages/epg.xml";
  const r=await fetch(previousUrl,{headers:{"user-agent":USER_AGENT},signal:AbortSignal.timeout(30000)});
  if(!r.ok) throw new Error("No existe una guía previa válida y falló la extracción: "+error);
  const xml=await r.text();
  if(!xml.includes("<tv ")||!xml.includes("</tv>")||!xml.includes('channel id="movistar.es.')) throw new Error("La guía anterior no supera la validación; se cancela la publicación.");
  await fs.writeFile("dist/epg.xml",xml);
  await fs.writeFile("dist/epg.xml.gz",gzipSync(Buffer.from(xml)));
  await fs.writeFile("dist/validation.json",JSON.stringify({generatedAt:new Date().toISOString(),status:"conservado",error},null,2));
  console.log("Se conserva la última guía válida."); process.exit(0);
}
result.programs.sort((a,b)=>a.start.localeCompare(b.start)||a.channel.localeCompare(b.channel));
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE tv SYSTEM "xmltv.dtd">\n<tv generator-info-name="ottlat/mov.es" generator-info-url="https://github.com/ottlat/mov.es">\n'+result.channels.map(channelXml).join("\n")+"\n"+result.programs.map(programmeXml).join("\n")+"\n</tv>\n";
const report={generatedAt:new Date().toISOString(),source:"Movistar Plus España EPG API",timezone:"UTC (+0000)",window:{firstMadridDate:result.firstDate,days:DAYS},totalChannels:result.channels.length,totalProgrammes:result.programs.length,channelsWithProgramming:new Set(result.programs.map(p=>p.channel)).size,duplicatesRemoved:result.duplicates,status,error};
if(!report.totalChannels||!report.totalProgrammes) throw new Error("La guía generada está vacía");
await fs.writeFile("dist/epg.xml",xml);
await fs.writeFile("dist/epg.xml.gz",gzipSync(Buffer.from(xml)));
await fs.writeFile("dist/validation.json",JSON.stringify(report,null,2));
console.log("OK: "+report.totalChannels+" canales; "+report.totalProgrammes+" programas; "+report.duplicatesRemoved+" duplicados eliminados.");
