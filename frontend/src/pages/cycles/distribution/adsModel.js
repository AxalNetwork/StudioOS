export const AD_MONEY_BANNER = 'Spend is charged by each ad platform to your own account. Axal never holds ad money.';
export const NO_AD_ACCOUNT = 'Not recorded: no ad account connected';
export const X_LIMIT = 280;
export const PLACEMENTS = [
  { key:'google_search_text', name:'Google Search · text', field:'body' },
  { key:'youtube_16_9', name:'YouTube · 16:9', field:'script' },
  { key:'meta_feed_4_5', name:'Meta · feed 4:5', field:'body' },
  { key:'x_promoted_post', name:'X · promoted post', field:'body' },
];
export const sliderAmount = (percent, budget) => budget == null ? null : Math.round(Math.max(0,Math.min(100,Number(percent)||0))*budget/100);
export const amountSlider = (amount,budget) => !budget || amount==null ? 0 : Math.min(100,amount/budget*100);
export function budgetTotal(channels) {
  if(!channels.length || channels.some(c=>c.planned_budget_cents==null)) return null;
  return channels.reduce((sum,c)=>sum+c.planned_budget_cents,0);
}
/** D10821: the campaign's months that have begun by `until`, and any later month somebody recorded. Empty without both campaign dates. */
export function spendMonths(channels,campaign,until) {
  if(!campaign.starts_on || !campaign.ends_on) return [];
  const recorded=channels.flatMap(c=>c.months.map(m=>m.month)).sort().at(-1) ?? '';
  const now=String(until ?? campaign.ends_on).slice(0,7), end=campaign.ends_on.slice(0,7), last=now>recorded ? now : recorded;
  const months=[];
  for(let m=campaign.starts_on.slice(0,7); m<=end && m<=last;) {
    months.push(m);
    const [y,n]=m.split('-').map(Number); m=n===12 ? `${y+1}-01` : `${y}-${String(n+1).padStart(2,'0')}`;
  }
  return months;
}
/** "Oct", with its year when the months shown cross into another one. */
export function monthLabel(month,months) {
  const name=new Intl.DateTimeFormat('en-GB',{month:'short',timeZone:'UTC'}).format(new Date(`${month}-01T00:00:00Z`));
  return new Set(months.map(m=>m.slice(0,4))).size>1 ? `${name} ${month.slice(0,4)}` : name;
}
/** One cell of the spend table. A month nobody recorded has no amount; it is never a zero. */
export function spendCell(channel,month) {
  if(channel.spend_reason?.startsWith('Unreadable')) return { state:'unreadable' };
  const row=channel.months.find(m=>m.month===month);
  return row ? { state:'recorded', cents:row.spend_cents, source:row.source } : { state:'missing' };
}
/** Open ad proposals for this campaign, by placement. A draft for a new campaign's form is not this campaign's. */
export const placementProposals = (rows,uid,placement) => (rows ?? []).filter(p=>p.status==='proposed'&&p.payload?.kind==='ad_creative'&&p.payload.target==='campaign'&&p.payload.campaign_uid===uid&&p.payload.placement===placement);
