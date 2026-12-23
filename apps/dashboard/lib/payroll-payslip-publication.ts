/**
 * Payslips must publish the payroll result already saved for the bank schedule.
 * Calculating again replaces that result and the two reports stop agreeing.
 */
export const PAYSLIP_REQUIRES_RELEASED_RESULT =
  'Released payroll result is missing. Release the payroll again before publishing payslips.';

export const recordsForPayslipPublication = <T>(records: T[] | null | undefined): T[] => {
  if (!records?.length) throw new Error(PAYSLIP_REQUIRES_RELEASED_RESULT);
  return records;
};
