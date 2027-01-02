import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search, MessageSquare, Inbox, Package, FileText, Handshake, Send } from 'lucide-react';
import IncomingLeadsStrip from '../components/IncomingLeadsStrip';
import ServiceRequests from '../components/ServiceRequests.jsx';
import {
  BrowseTab as ServicesBrowseTab,
  MineTab as OfferingsTab,
} from './ServiceCatalogPage';
import {
  BrowseTab as NeedsBrowseTab,
  MyNeedsTab,
  MyQuotesTab,
  EngagementsTab,
} from './NeedsBoardPage';

// Founder-facing Marketplace (Task #2). A single, deep-linkable page that merges
// the two halves of the partner-services marketplace — the Service Catalogue
// (supply: browse productised offerings and book them) and the Needs Board
// (demand: post needs/RFPs and collect quotes) — into one role-aware tab bar.
// An accepted quote becomes an engagement. A booked service is a request to the
// firm (D8684, #11284), listed under "My requests" and never as an engagement.
//
// The individual tab bodies are the *exact* components from NeedsBoardPage and
// ServiceCatalogPage (reused via named exports, not re-implemented), so every
// action — post a need, submit/accept/reject/withdraw quotes, book a service,
// manage offerings and the engagement state machine — carries over unchanged.
// D2319 retires /needs and /services; founders link here
// directly, while the other profiles use Pipeline Leads or Offers Catalog.

export default function FounderMarketplacePage({ user }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const isFounder = user?.role === 'founder';
  const isPartner = user?.role === 'partner';
  const isAdmin = user?.role === 'admin';

  const [tab, setTab] = useState(searchParams.get('tab') || 'services');
  useEffect(() => { setSearchParams({ tab }, { replace: true }); }, [tab]); // eslint-disable-line

  const tabs = [
    { key: 'services', label: 'Services', icon: Package },
    { key: 'needs', label: 'Needs', icon: Search },
    ...(isFounder ? [{ key: 'requests', label: 'My requests', icon: Send }, { key: 'mine', label: 'My needs', icon: Inbox }] : []),
    ...(isPartner || isAdmin ? [{ key: 'offerings', label: 'My offerings', icon: MessageSquare }] : []),
    ...(isPartner ? [{ key: 'quotes', label: 'My quotes', icon: FileText }] : []),
    { key: 'engagements', label: 'Engagements', icon: Handshake },
  ];
  // A link to a tab this person does not have (or to the removed Stripe one, #11286) opens Services.
  const shown = tabs.some((t) => t.key === tab) ? tab : 'services';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">Marketplace</h1>
        <p className="text-sm text-gray-500 mt-1">
          Browse ready-made partner services with fixed price, scope and SLA — or post a need
          and collect quotes. Booking a service sends the firm a request; accepting a quote
          starts an engagement.
        </p>
      </div>

      {/* Inbound partner leads captured on the founder's landing pages, routed
          to the marketplace destination. Founder/admin only. */}
      {(isFounder || isAdmin) && (
        <IncomingLeadsStrip
          audience="partner"
          sectionLabel="INBOUND LEADS · BRAND & PAGES"
          title="New partner leads"
          blurb="Partners who reached out via your landing pages."
        />
      )}

      <div className="border-b border-gray-200 flex gap-6 overflow-x-auto dark:border-gray-800">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.key} onClick={() => setTab(t.key)}
              className={`flex items-center gap-2 px-1 py-3 text-sm border-b-2 -mb-px whitespace-nowrap ${shown === t.key ? 'border-violet-600 text-violet-700 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-900'}`}>
              <Icon size={14} /> {t.label}
            </button>
          );
        })}
      </div>

      {shown === 'services' && <ServicesBrowseTab user={user} isFounder={isFounder} onSeeRequests={() => setTab('requests')} />}
      {shown === 'requests' && isFounder && <ServiceRequests side="sent" />}
      {shown === 'needs' && <NeedsBrowseTab user={user} />}
      {shown === 'mine' && isFounder && <MyNeedsTab user={user} />}
      {shown === 'offerings' && (isPartner || isAdmin) && <OfferingsTab user={user} />}
      {shown === 'quotes' && isPartner && <MyQuotesTab />}
      {shown === 'engagements' && <EngagementsTab user={user} />}
    </div>
  );
}
