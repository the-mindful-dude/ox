export type MonitorHysteresisInput = { previousConditionMet: boolean | null; consecutiveFailureCount: number; consecutiveRecoveryCount: number; observedConditionMet: boolean; failureThreshold: number; recoveryThreshold: number };
export type MonitorHysteresisResult = { conditionMet: boolean; consecutiveFailureCount: number; consecutiveRecoveryCount: number; transitioned: boolean };
/** Apply consecutive-sample hysteresis to raw monitor observations. */
export function evaluateMonitorHysteresis(input: MonitorHysteresisInput): MonitorHysteresisResult {
 const validCount=(value:number)=>Number.isInteger(value)&&value>=0&&value<=10;
 if(!validCount(input.consecutiveFailureCount)||!validCount(input.consecutiveRecoveryCount)||!Number.isInteger(input.failureThreshold)||input.failureThreshold<1||input.failureThreshold>10||!Number.isInteger(input.recoveryThreshold)||input.recoveryThreshold<1||input.recoveryThreshold>10) throw new RangeError("invalid_monitor_hysteresis_config");
 const failures=input.observedConditionMet?Math.min(10,input.consecutiveFailureCount+1):0;
 const recoveries=input.observedConditionMet?0:Math.min(10,input.consecutiveRecoveryCount+1);
 const previous=input.previousConditionMet??false;
 const conditionMet=input.observedConditionMet?(previous||failures>=input.failureThreshold):(previous&&recoveries<input.recoveryThreshold);
 return {conditionMet,consecutiveFailureCount:failures,consecutiveRecoveryCount:recoveries,transitioned:input.previousConditionMet!==null&&previous!==conditionMet};
}
