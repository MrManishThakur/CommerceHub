const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

/** 4990000 becomes "₹49,900.00". For display only: never calculate with the result. */
export function formatRupees(paise: number): string {
  return rupees.format(paise / 100);
}
