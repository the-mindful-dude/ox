import {describe,expect,it} from "vitest";
import {isPublicMonitorAddress,normalizeMonitorHostname} from "./dns-tls-monitor";
describe("DNS and TLS monitor target safety",()=>{
 it("rejects private and special address ranges",()=>{for(const ip of ["127.0.0.1","10.0.0.1","192.168.1.1","169.254.1.1","100.64.0.1"])expect(isPublicMonitorAddress(ip,4)).toBe(false);expect(isPublicMonitorAddress("8.8.8.8",4)).toBe(true);});
 it("rejects local, literal and non-default-port targets",()=>{for(const host of ["localhost","service.local","127.0.0.1","https://example.com:8443","http://example.com"])expect(normalizeMonitorHostname(host)).toBeNull();expect(normalizeMonitorHostname("status.example.com")).toBe("status.example.com");});
});
