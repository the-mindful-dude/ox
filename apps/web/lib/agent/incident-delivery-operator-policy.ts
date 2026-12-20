export type IncidentDeliveryOperatorActions = {
  replay: boolean;
  retryNow: boolean;
  cancel: boolean;
};

/**
 * Keep the operator UI aligned with the API's delivery-state transition rules.
 * This is presentation eligibility only; the API rechecks all conditions under
 * row locks before applying an action.
 */
export function getIncidentDeliveryOperatorActions(status: string, destinationEnabled: boolean): IncidentDeliveryOperatorActions {
  return {
    replay: status === "dead_lettered" && destinationEnabled,
    retryNow: status === "retrying" && destinationEnabled,
    cancel: status === "queued" || status === "retrying",
  };
}
