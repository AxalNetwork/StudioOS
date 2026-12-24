/** D10654 part 3 (#10654): `/delivery/deliverables`: the commercial record of signed pilots, then the log (`DeliverablesZone.jsx`). */
import React from 'react';
import CommercialRecord from './CommercialRecord';
import DeliverablesZone from './DeliverablesZone';

export default function DeliverablesPage() {
  return <><CommercialRecord /><DeliverablesZone /></>;
}
