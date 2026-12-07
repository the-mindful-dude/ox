import {describe,expect,it} from "vitest";
import {isPublicMonitorAddress,normalizeMonitorHostname,parseDnsMonitorConfig,parseTlsMonitorConfig} from "./dns-tls-monitor";
describe("DNS and TLS monitor target safety",()=>{
 it("rejects private and special address ranges",()=>{for(const ip of ["127.0.0.1","10.0.0.1","192.168.1.1","169.254.1.1","100.64.0.1"])expect(isPublicMonitorAddress(ip,4)).toBe(false);expect(isPublicMonitorAddress("8.8.8.8",4)).toBe(true);});
 it("rejects local, literal and non-default-port targets",()=>{for(const host of ["localhost","service.local","127.0.0.1","https://example.com:8443","http://example.com"])expect(normalizeMonitorHostname(host)).toBeNull();expect(normalizeMonitorHostname("status.example.com")).toBe("status.example.com");});
});

describe("DNS and TLS monitor configuration",()=>{
 it("accepts bounded DNS record monitors",()=>{expect(parseDnsMonitorConfig({monitorType:"dns_records",hostname:"status.example.com",recordTypes:["A","TXT"],intervalMinutes:15})).not.toBeNull();expect(parseDnsMonitorConfig({monitorType:"dns_records",hostname:"status.example.com",recordTypes:["A","AAAA","CNAME","MX","TXT","CAA"],intervalMinutes:15})).toBeNull();});
 it("accepts bounded TLS warning configuration",()=>{expect(parseTlsMonitorConfig({monitorType:"tls_certificate",hostname:"status.example.com",warningDays:30,intervalMinutes:60})).not.toBeNull();expect(parseTlsMonitorConfig({monitorType:"tls_certificate",hostname:"localhost",warningDays:30,intervalMinutes:60})).toBeNull();});
});
