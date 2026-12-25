import * as stylex from '@stylexjs/stylex';
import type { ReactElement } from 'react';
import type {
  MarketplaceSkill,
  MarketplaceSkillAddCandidates,
  MarketplaceSkillTargets,
} from '@botharness/host-protocol/marketplace-skill';

import { color, radius, space, text } from './ds/tokens.stylex.js';
import type { BotHarnessTranslate } from './locale.js';
import { SkillAuthor } from './market-skill-publish.js';
import { marketplaceLanguage } from './marketplace.js';

const styles = stylex.create({
  source: {
    color: color.muted,
    fontSize: text.metaSize,
    lineHeight: text.metaLine,
    overflowWrap: 'anywhere',
  },
  summary: {
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr)',
    columnGap: space.x4,
    rowGap: space.x2,
    margin: 0,
    padding: space.x4,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    fontSize: text.metaSize,
    lineHeight: text.metaLine,
  },
  term: { color: color.muted },
  value: { margin: 0, color: color.fg, overflowWrap: 'anywhere' },
  unset: { color: color.subtle },
});

export function skillFolder(skill: MarketplaceSkill): string {
  return skill.path === '' ? skill.fullName : `${skill.fullName} · ${skill.path}`;
}

export function skillCardSource(
  skill: MarketplaceSkill,
  listed: readonly MarketplaceSkill[],
): string {
  return listed.some(
    (other) =>
      other.id !== skill.id && other.name === skill.name && other.fullName === skill.fullName,
  )
    ? [skill.path, skill.fullName].filter((part) => part !== '').join(' · ')
    : skill.fullName;
}

export function SkillSource({
  skill,
  t,
}: {
  skill: MarketplaceSkill;
  t: BotHarnessTranslate;
}): ReactElement {
  return skill.upload === undefined ? (
    <a href={skill.htmlUrl} target="_blank" rel="noreferrer" {...stylex.props(styles.source)}>
      {skillFolder(skill)}
    </a>
  ) : (
    <SkillAuthor skill={skill} t={t} />
  );
}

export function SkillAddSummary({
  skill,
  candidates,
  targets,
  t,
}: {
  skill: MarketplaceSkill;
  candidates: MarketplaceSkillAddCandidates;
  targets: MarketplaceSkillTargets;
  t: BotHarnessTranslate;
}): ReactElement {
  const names = [
    ...(targets.global ? [t('market.skills.global')] : []),
    ...candidates.bots
      .filter((bot) => targets.bots.includes(bot.slug))
      .map((bot) => bot.displayName),
  ];
  const list = new Intl.ListFormat(marketplaceLanguage(t) === 'zh' ? 'zh-CN' : 'en', {
    style: 'narrow',
  });
  return (
    <dl {...stylex.props(styles.summary)} data-market-skill-summary="">
      <dt {...stylex.props(styles.term)}>{t('market.skills.source')}</dt>
      <dd {...stylex.props(styles.value)} data-market-skill-source="">
        <SkillSource skill={skill} t={t} />
      </dd>
      <dt {...stylex.props(styles.term)}>{t('market.skills.addTo')}</dt>
      <dd
        {...stylex.props(styles.value, names.length === 0 && styles.unset)}
        data-market-skill-targets=""
        aria-live="polite"
      >
        {names.length === 0 ? t('market.skills.targetUnset') : list.format(names)}
      </dd>
    </dl>
  );
}
