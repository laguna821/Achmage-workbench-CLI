// Read by check-hop-sources.mjs and build-hwp-studio.mjs. Delete (and drop its uses) once the engine is rebuilt at the pin.
// The pin may run ahead of the combined engine by exactly the engine patches named here (appended upstream,
// none of the earlier ones changed). IeumOffice v0.14.2 (engine 0.9.1-ieum.50) adds 15 to the 49 of v0.13.6;
// its Hangul page calls their new engine methods (getColumnDefAt, setColumnDefAt, getParagraphLineSegs,
// setTabWidthsFilledAfterSave) only behind `typeof` checks, so it runs on this engine without them
// (the column-setting break answers unsupported_engine). They arrive with the next engine rebuild (track V5).
export const ENGINE_BEHIND = {
  /** the IeumOffice pin the combined engine (third_party/hop, engine.ts) was taken at: v0.13.6 */
  from: '053efd211824dc5c9b90f2dbe81608964411a701',
  /** the IeumOffice pin that is ahead of it: v0.14.2 */
  commit: 'bf5ebf92a6cfe792afffcadab7fd41c8ffb44c91',
  engine: '0.9.1-ieum.50',
  /** the engine methods those patches add, which the combined engine therefore lacks (apps/host/src/hop-engine.test.ts pins exactly these) */
  methods: ['getColumnDefAt', 'getParagraphLineSegs', 'setColumnDefAt', 'setTabWidthsFilledAfterSave'],
  patches: [
    '0069-save-first-level-numbering-restarts.patch', '0070-preserve-reopened-header-footer-page-fields.patch',
    '0071-column-setting-break.patch', '0072-head-band-line-spacing.patch', '0073-column-zone-rewrap.patch',
    '0074-restyle-keeps-ladder.patch', '0075-column-starts-on-save.patch', '0076-zone-under-self-spaced-band.patch',
    '0077-tab-rows-kept-when-widths-filled.patch', '0078-column-table-not-above-paragraph.patch',
    '0079-hwpx-tab-rows-kept-when-widths-filled.patch', '0080-zone-under-unstored-band.patch',
    '0081-canvas-text-render-fast-path.patch', '0082-canvas-metric-requests-cache.patch', '0083-overlay-table-para-margins.patch',
  ],
};
