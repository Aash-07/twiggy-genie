/** Money is integer paise internally. Public fields are rupees. */
export const toPaise = (rupees: number): number => Math.round(rupees * 100);
export const toRupees = (paise: number): number => paise / 100;

const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const formatRupees = (rupees: number): string =>
  `₹${Number.isInteger(rupees) ? whole.format(rupees) : cents.format(rupees)}`;

/** Totals strictly above this amount need two separate approvals. */
export const SECOND_CONFIRMATION_ABOVE_RUPEES = 2000;
export const DEFAULT_BUDGET_RUPEES = 5000;
