import React from 'react';
import { Link } from 'react-router-dom';
import { Link2Off } from 'lucide-react';

/**
 * D9195 (#9195): /network-intro/:token, the landing page of the old off-platform introduction invite
 * (Task #12). Its client family (`api.networkIntros`) and Worker routes were removed with the network
 * consolidation, so the page could only show "Cannot read properties of undefined (reading 'invite')".
 * The address stays mounted so an old email's link lands here, and the page now says the link is no
 * longer used. It reads nothing and calls no API.
 */
export default function NetworkIntroReviewPage() {
  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50 py-8 dark:bg-gray-950">
      <div className="w-full max-w-md rounded-3xl border border-gray-200 bg-white p-6 text-center dark:border-gray-800 dark:bg-gray-900" data-testid="network-intro-retired">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-gray-100 dark:bg-gray-800">
          <Link2Off size={26} className="text-gray-500 dark:text-gray-400" aria-hidden="true" />
        </div>
        <h1 className="mb-2 text-xl font-bold text-gray-900 dark:text-gray-100">This introduction link is no longer used</h1>
        <p className="mb-6 text-sm text-gray-600 dark:text-gray-400">
          Introduction invites sent by email were retired, so there is nothing to accept or decline here.
        </p>
        <Link to="/" className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-violet-600 px-4 text-sm font-medium text-white hover:bg-violet-700">
          Go to axal.vc
        </Link>
      </div>
    </div>
  );
}
