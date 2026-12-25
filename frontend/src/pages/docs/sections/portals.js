export default {
  id: 'portals',
  title: 'Portal Experiences',
  icon: 'LayoutDashboard',
  subsections: [
    {
      id: 'portfolio-health',
      title: 'Investor Portfolio Health',
      overview:
        "Portfolio Health gives investors a one-screen read on every company they’ve backed: traffic-light status, this month’s metrics, upcoming capital calls, and a watchlist of follow-on candidates.",
      howto: [
        'Open Investor Portal → Portfolio Health.',
        'Filter by sector, stage, or status.',
        'Click any company for the deep view: metrics, updates, cap table snapshot.',
      ],
      tips: [
        'Status is computed from metric trend lines — yellow means a metric slipped this month, not the whole company.',
      ],
      pitfalls: [
        'Reading the green light as “all clear” can miss a slow burn — open the deep view monthly.',
        'A red light without a recent update may mean stale data, not a failing company; check the last-updated stamp.',
      ],
      related: [
        { label: 'Funds, Reserves, Waterfall', href: '#capital/funds' },
        { label: 'Investor billing & tiers', href: '#account/investor-billing' },
      ],
    },
    {
      id: 'partner',
      title: 'Partner workspace',
      overview:
        "Studio is the home for service providers: your leads and proposals under Pipeline, your engagements under Delivery, your service catalog and perk deals under Offers, demand insights, and your office-hours schedule.",
      howto: [
        'Open Studio from the sidebar (default landing page for partner accounts).',
        'Manage your service listings under Offers · Catalog.',
        'Read the open founder needs matched to your firm under Pipeline · Leads.',
        'At the top of Leads, Opportunities lists each client need you are working, with its next action and dated scope, deliverables, collection and renewal. Choose Next action on a lead to add it. Choose a client’s name to record the owner, the next action, its date and what the buyer said must be true for them to buy.',
        'When the client signs, open the opportunity and choose Hand off to Delivery. Check the list against the signed scope, choose who must deliver, then hand it off. Each line becomes a deliverable marked Not sent. This happens once, and no message goes to the client.',
        'If a client disputes something you sent, choose Client disputed on it under Delivery · Deliverables. Their unpaid invoice shows as on hold until you record how you put it right. Your answer does not sign the deliverable off: only the client can.',
        'To limit what a colleague sees, open Firm Settings and find Who does what. Your firm’s main account gives them sales, delivery, support or finance. With none, they do everything in the firm. If a page says Refused, the link on it shows who sets this.',
        'Publish open slots under My Office Hours.',
      ],
      tips: [
        'Demand Insights tells you which service categories founders want most — a great signal for pricing or new offerings.',
        'Fast response time is the biggest differentiator on a founder need.',
      ],
      pitfalls: [
        'Listing services without sample work or reviews leaves you below partners who do — fill the profile out fully.',
        'Leaving a lead unread for more than 24 hours costs you most of the deal flow.',
      ],
      related: [
        { label: 'Marketplace', href: '#network/marketplace' },
        { label: 'Office Hours', href: '#validate-grow/office-hours' },
        { label: 'Partner deal engine', href: '#partnerships/deal-engine' },
      ],
    },
    {
      id: 'advisor',
      title: 'Advisor Engagements',
      overview:
        "Advisors get a focused portal for booked sessions, mentee notes, and feedback after each meeting. Reflections are private to you and the studio team unless you share them.",
      howto: [
        'Open Advisors → My Engagements.',
        'See upcoming sessions with prep notes from each mentee.',
        'After each session, capture a short reflection.',
      ],
      tips: [
        'Patterns across mentees are gold — the studio team uses them to identify systemic gaps in the program.',
        'Time-block your office hours so mentees can find slots without a back-and-forth.',
      ],
      pitfalls: [
        'Skipping the reflection means the next session starts cold — even one sentence helps.',
        'Publishing too many slots and then cancelling hurts your match score; publish what you can keep.',
      ],
      related: [
        { label: 'Office Hours', href: '#validate-grow/office-hours' },
      ],
    },
  ],
};
