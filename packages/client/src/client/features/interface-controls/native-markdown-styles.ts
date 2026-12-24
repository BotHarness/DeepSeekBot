const SURFACES =
  ':is(.bh-bubble-body-markdown, .bh-market-readme, .bh-release-note-summary, .bh-release-note-text, .bh-telemetry-notice-row > dd)';

export const NATIVE_MARKDOWN_CSS = `${SURFACES} :where([class*='markdown']) {
  color: var(--tobs-ink-primary);
}
${SURFACES} li::marker {
  color: var(--tobs-ink-secondary);
}
${SURFACES} :where([class*='markdown']) a {
  color: var(--tobs-accent-ink);
}
${SURFACES} :not(pre) > code {
  border-color: color-mix(in srgb, currentColor 10%, transparent);
  background: color-mix(in srgb, currentColor 6%, transparent);
}
${SURFACES} blockquote {
  border-left-color: color-mix(in srgb, currentColor 40%, transparent);
}
${SURFACES} :is(th, td) {
  border-bottom-color: color-mix(in srgb, currentColor 12%, transparent);
}
${SURFACES} hr {
  background: color-mix(in srgb, currentColor 12%, transparent);
}
`;
