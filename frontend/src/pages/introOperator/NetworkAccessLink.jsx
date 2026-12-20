/** D10717 (#10717), NIE28: the two desk headers offer Network access to HQ Super Admins. */
import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuthSync';
import { useViewAsBranch } from '../../contexts/ViewAsBranchContext';
import { BTN } from '../introRequests/introKit.jsx';
import { canSeeNetworkAccess, NETWORK_ACCESS } from './networkAccessModel.js';

export default function NetworkAccessLink({ refused = false }) {
  const auth = useAuth();
  const { branch } = useViewAsBranch();
  if (!canSeeNetworkAccess(auth?.user, branch)) return null;
  return <Link className={BTN} to={NETWORK_ACCESS}>{refused ? 'Grant access in Network access' : 'Network access'}</Link>;
}
