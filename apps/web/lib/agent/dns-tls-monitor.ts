import { resolve4, resolve6, resolveCname, resolveMx, resolveTxt, lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { connect as tlsConnect, checkServerIdentity } from "node:tls";
import { createHash } from "node:crypto";

const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [ip, bits] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",4],["240.0.0.0",4]] as const) blocked4.addSubnet(ip,bits,"ipv4");
for (const [ip,bits] of [["::",128],["::1",128],["::ffff:0:0",96],["64:ff9b::",96],["100::",64],["2001::",23],["2001:db8::",32],["2002::",16],["fc00::",7],["fe80::",10],["ff00::",8]] as const) blocked6.addSubnet(ip,bits,"ipv6");
export function isPublicMonitorAddress(address:string,family:number){return family===4?!blocked4.check(address,"ipv4"):family===6?!blocked6.check(address,"ipv6"):false;}
export function normalizeMonitorHostname(input:string):string|null{
  try{const u=new URL(input.includes("://")?input:`https://${input}`);if(u.protocol!=="https:"||u.port&&u.port!=="443"||u.username||u.password||u.pathname!=="/"||u.search||u.hash)return null;const h=u.hostname.toLowerCase();if(!h.includes(".")||h.length>253||h.endsWith(".")||isIP(h)||h==="localhost"||h.endsWith(".localhost")||h.endsWith(".local"))return null;return h;}catch{return null;}
}
async function publicAnswers(host:string){const rows=await lookup(host,{all:true,verbatim:true});if(!rows.length||rows.some(x=>!isPublicMonitorAddress(x.address,x.family)))throw new Error("blocked_address");return rows;}
export type DnsRecordType="A"|"AAAA"|"CNAME"|"MX"|"TXT";

export type DnsMonitorConfig={monitorType:"dns_records";hostname:string;recordTypes:DnsRecordType[];intervalMinutes:number;failureThreshold:number;recoveryThreshold:number};
export type TlsMonitorConfig={monitorType:"tls_certificate";hostname:string;warningDays:number;intervalMinutes:number;failureThreshold:number;recoveryThreshold:number};
export function parseDnsMonitorConfig(value:unknown):DnsMonitorConfig|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;const v=value as Record<string,unknown>;
 const failureThreshold=v.failureThreshold??1,recoveryThreshold=v.recoveryThreshold??1;
 if(v.monitorType!=="dns_records"||typeof v.hostname!=="string"||!normalizeMonitorHostname(v.hostname)||!Array.isArray(v.recordTypes)||v.recordTypes.length<1||v.recordTypes.length>5||!v.recordTypes.every(x=>["A","AAAA","CNAME","MX","TXT"].includes(String(x)))||!Number.isInteger(v.intervalMinutes)||Number(v.intervalMinutes)<5||Number(v.intervalMinutes)>1440||!Number.isInteger(failureThreshold)||Number(failureThreshold)<1||Number(failureThreshold)>10||!Number.isInteger(recoveryThreshold)||Number(recoveryThreshold)<1||Number(recoveryThreshold)>10)return null;
 return {monitorType:"dns_records",hostname:v.hostname,recordTypes:[...new Set(v.recordTypes as DnsRecordType[])],intervalMinutes:Number(v.intervalMinutes),failureThreshold:Number(failureThreshold),recoveryThreshold:Number(recoveryThreshold)};
}
export function parseTlsMonitorConfig(value:unknown):TlsMonitorConfig|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;const v=value as Record<string,unknown>;
 const failureThreshold=v.failureThreshold??1,recoveryThreshold=v.recoveryThreshold??1;
 if(v.monitorType!=="tls_certificate"||typeof v.hostname!=="string"||!normalizeMonitorHostname(v.hostname)||!Number.isInteger(v.warningDays)||Number(v.warningDays)<1||Number(v.warningDays)>365||!Number.isInteger(v.intervalMinutes)||Number(v.intervalMinutes)<5||Number(v.intervalMinutes)>1440||!Number.isInteger(failureThreshold)||Number(failureThreshold)<1||Number(failureThreshold)>10||!Number.isInteger(recoveryThreshold)||Number(recoveryThreshold)<1||Number(recoveryThreshold)>10)return null;
 return {monitorType:"tls_certificate",hostname:v.hostname,warningDays:Number(v.warningDays),intervalMinutes:Number(v.intervalMinutes),failureThreshold:Number(failureThreshold),recoveryThreshold:Number(recoveryThreshold)};
}

export async function inspectDnsRecords(hostInput:string,types:DnsRecordType[]){
 const host=normalizeMonitorHostname(hostInput);if(!host||!types.length||types.length>5)throw new Error("invalid_target");
 const records:Record<string,string[]>={};
 for(const type of [...new Set(types)].sort()){
  try{
   const values=type==="A"?await resolve4(host):type==="AAAA"?await resolve6(host):type==="CNAME"?await resolveCname(host):type==="MX"?(await resolveMx(host)).map(x=>`${x.priority} ${x.exchange}`): (await resolveTxt(host)).map(x=>x.join(""));
   if(type==="A"&&values.some(value=>!isPublicMonitorAddress(String(value),4)))throw new Error("blocked_address");
   if(type==="AAAA"&&values.some(value=>!isPublicMonitorAddress(String(value),6)))throw new Error("blocked_address");
   records[type]=values.map(v=>String(v).trim()).sort().slice(0,100);
  }catch(error){const code=(error as NodeJS.ErrnoException).code;if(code==="ENODATA"||code==="ENOTFOUND")records[type]=[];else throw new Error("dns_lookup_failed");}
 }
 const fingerprint=createHash("sha256").update(JSON.stringify(records)).digest("hex");
 return {hostname:host,records,fingerprint};
}
export async function inspectTlsCertificate(hostInput:string,warningDays=30){
 const host=normalizeMonitorHostname(hostInput);if(!host||!Number.isInteger(warningDays)||warningDays<1||warningDays>365)throw new Error("invalid_target");
 const addresses=await publicAnswers(host);const target=addresses[0]!;
 return new Promise<{hostname:string;validFrom:string;validTo:string;daysRemaining:number;expired:boolean;warning:boolean;fingerprint:string}>((resolve,reject)=>{
  let done=false;const finish=(error?:Error,value?:{hostname:string;validFrom:string;validTo:string;daysRemaining:number;expired:boolean;warning:boolean;fingerprint:string})=>{if(done)return;done=true;clearTimeout(timer);socket.destroy();error?reject(error):resolve(value!);};
  const socket=tlsConnect({host:target.address,port:443,servername:host,rejectUnauthorized:true,checkServerIdentity:(_name,cert)=>checkServerIdentity(host,cert),lookup:(_hostname:any,_options:any,callback:any)=>callback(null,target.address,target.family)});
  const timer=setTimeout(()=>finish(new Error("tls_timeout")),5000);
  socket.once("secureConnect",()=>{const cert=socket.getPeerCertificate();if(!cert.valid_to||!cert.valid_from||!cert.fingerprint256)return finish(new Error("certificate_unavailable"));const expiry=Date.parse(cert.valid_to);const daysRemaining=Math.floor((expiry-Date.now())/86_400_000);finish(undefined,{hostname:host,validFrom:cert.valid_from,validTo:cert.valid_to,daysRemaining,expired:daysRemaining<0,warning:daysRemaining<=warningDays,fingerprint:cert.fingerprint256});});
  socket.once("error",()=>finish(new Error("tls_validation_failed")));
 });
}

export type DnsTlsMonitorEvent = "monitor.dns_changed" | "monitor.condition_met" | "monitor.condition_cleared";
/** Keep DNS content changes distinct from health-state transitions. */
export function getDnsTlsMonitorEvents(input:{dnsRecordsChanged:boolean;previousConditionMet:boolean|null;conditionMet:boolean}):DnsTlsMonitorEvent[]{
 const events:DnsTlsMonitorEvent[]=[];
 if(input.dnsRecordsChanged)events.push("monitor.dns_changed");
 if(input.previousConditionMet===null){if(input.conditionMet)events.push("monitor.condition_met");}
 else if(input.previousConditionMet!==input.conditionMet)events.push(input.conditionMet?"monitor.condition_met":"monitor.condition_cleared");
 return events;
}
