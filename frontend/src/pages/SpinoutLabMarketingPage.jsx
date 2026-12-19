import React, { useState } from 'react';
import SitePage from '../components/site/SitePage';
import LabPublic, { useGraduates } from '../components/spinout/LabPublic';
import { labApplyHref, useCohortRecord } from '../lib/spinoutLab';
import { DEFAULT_TRACK } from '../lib/spinoutLabArsenal';

/**
 * `/spinout-lab`, signed out: the public Spin-Out Lab page.
 *
 * D7009 (#7009): built to the Public Site Spin-Out Lab canvas (#6979, D6979; boards WB-01, WB-05, WB-07), in the
 * site's frame (`SitePage`: nav, newsletter, footer). The body is `components/spinout/LabPublic.jsx`. Until D7009
 * this page rendered `LabIntro`, the signed-in overview's body; the canvas redraws the signed-out page on its own
 * (it revises D38's Intro and D305/D385's Landing), so the two surfaces no longer share a body. `LabIntro` still
 * serves the signed-in overview, which this canvas does not draw.
 */
export default function SpinoutLabMarketingPage() {
  // D6989: the starting point rides the apply link through sign-up to the application, which stores it.
  const [track, setTrack] = useState(DEFAULT_TRACK);
  // D385: the cohort as the server names it, the same read the brief makes.
  const cohort = useCohortRecord();
  const graduates = useGraduates();
  return (
    <SitePage title="Spin-Out Lab" path="/spinout-lab">
      <LabPublic read={cohort} graduates={graduates} track={track} onTrack={setTrack} applyHref={labApplyHref(track)} />
    </SitePage>
  );
}
