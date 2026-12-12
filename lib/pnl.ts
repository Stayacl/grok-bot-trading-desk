/** Cash identity. Entry fees live in cost once; unrealized is net exit value minus that cost. */
export function reconcilePnl(input: {
  cash: number;
  startEquity: number;
  open: { cost: number; value: number }[];
}): {
  equity: number;
  openExposure: number;
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
} {
  const openExposure = input.open.reduce((sum, row) => sum + row.cost, 0);
  const marked = input.open.reduce((sum, row) => sum + row.value, 0);
  const unrealizedPnl = input.open.reduce((sum, row) => sum + (row.value - row.cost), 0);
  const equity = input.cash + marked;
  const totalPnl = equity - input.startEquity;
  const realizedPnl = totalPnl - unrealizedPnl;
  return { equity, openExposure, realizedPnl, unrealizedPnl, totalPnl };
}
