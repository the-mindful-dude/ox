import {describe,expect,it} from "vitest";
import {isPublicMonitorAddress,normalizeMonitorHostname,parseDnsMonitorConfig,parseTlsMonitorConfig} from "./dns-tls-monitor";
describe("DNS and TLS monitor target safety",()=>{
 it("rejects private and special address ranges",()=>{for(const ip of ["127.0.0.1","10.0.0.1","192.168.1.1","169.254.1.1","100.64.0.1"])expect(isPublicMonitorAddress(ip,4)).toBe(false);expect(isPublicMonitorAddress("8.8.8.8",4)).toBe(true);});
 it("rejects local, literal and non-default-port targets",()=>{for(const host of ["localhost","service.local","127.0.0.1","https://example.com:8443","http://example.com"])expect(normalizeMonitorHostname(host)).toBeNull();expect(normalizeMonitorHostname("status.example.com")).toBe("status.example.com");});
});

describe("DNS and TLS monitor configuration",()=>{
 it("accepts bounded DNS record monitors and defaults hysteresis",()=>{expect(parseDnsMonitorConfig({monitorType:"dns_records",hostname:"status.example.com",recordTypes:["A","TXT"],intervalMinutes:15})).toMatchObject({failureThreshold:1,recoveryThreshold:1});expect(parseDnsMonitorConfig({monitorType:"dns_records",hostname:"status.example.com",recordTypes:["A","A","TXT"],intervalMinutes:15})?.recordTypes).toEqual(["A","TXT"]);expect(parseDnsMonitorConfig({monitorType:"dns_records",hostname:"status.example.com",recordTypes:["A","AAAA","CNAME","MX","TXT","CAA"],intervalMinutes:15})).toBeNull();expect(parseDnsMonitorConfig({monitorType:"dns_records",hostname:"status.example.com",recordTypes:["A"],intervalMinutes:15,failureThreshold:11})).toBeNull();});
 it("accepts bounded TLS warning configuration and validates hysteresis",()=>{expect(parseTlsMonitorConfig({monitorType:"tls_certificate",hostname:"status.example.com",warningDays:30,intervalMinutes:60})).toMatchObject({failureThreshold:1,recoveryThreshold:1});expect(parseTlsMonitorConfig({monitorType:"tls_certificate",hostname:"status.example.com",warningDays:30,intervalMinutes:60,failureThreshold:3,recoveryThreshold:2})).toMatchObject({failureThreshold:3,recoveryThreshold:2});expect(parseTlsMonitorConfig({monitorType:"tls_certificate",hostname:"status.example.com",warningDays:30,intervalMinutes:60,recoveryThreshold:0})).toBeNull();expect(parseTlsMonitorConfig({monitorType:"tls_certificate",hostname:"localhost",warningDays:30,intervalMinutes:60})).toBeNull();});
});

import {getDnsTlsMonitorEvents} from "./dns-tls-monitor";
describe("DNS/TLS monitor event transitions",()=>{
 it("emits DNS content changes independently of health transitions",()=>{
  expect(getDnsTlsMonitorEvents({dnsRecordsChanged:true,previousConditionMet:false,conditionMet:true})).toEqual(["monitor.dns_changed","monitor.condition_met"]);
 });
 it("emits both DNS change and recovery when both occur in one probe",()=>{
  expect(getDnsTlsMonitorEvents({dnsRecordsChanged:true,previousConditionMet:true,conditionMet:false})).toEqual(["monitor.dns_changed","monitor.condition_cleared"]);
 });
 it("does not turn an unchanged DNS baseline into an incident",()=>{
  expect(getDnsTlsMonitorEvents({dnsRecordsChanged:false,previousConditionMet:false,conditionMet:false})).toEqual([]);
 });
 it("emits an initial unhealthy state only when the threshold has actually been crossed",()=>{
  expect(getDnsTlsMonitorEvents({dnsRecordsChanged:false,previousConditionMet:null,conditionMet:false})).toEqual([]);
  expect(getDnsTlsMonitorEvents({dnsRecordsChanged:false,previousConditionMet:null,conditionMet:true})).toEqual(["monitor.condition_met"]);
 });
});
