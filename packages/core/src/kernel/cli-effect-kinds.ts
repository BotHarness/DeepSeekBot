import type { ToolEffects } from './tool-effects-contract.js';

export const read = { changes: 'none', reach: 'local', personalData: true } satisfies ToolEffects;
export const write = { ...read, changes: 'reversible' } satisfies ToolEffects;
export const externalRead = { ...read, reach: 'external' } satisfies ToolEffects;
export const external = {
  ...write,
  changes: 'irreversible',
  reach: 'external',
} satisfies ToolEffects;
export const externalWrite = { ...write, reach: 'external' } satisfies ToolEffects;
export const destructive = { ...write, changes: 'irreversible' } satisfies ToolEffects;
export const memoryRead = { ...read, reach: 'memory' } satisfies ToolEffects;
export const memoryWrite = { ...write, reach: 'memory' } satisfies ToolEffects;
export const secretRead = { ...read, secrets: true } satisfies ToolEffects;
export const destructiveSecret = { ...destructive, secrets: true } satisfies ToolEffects;
export const secretWrite = { ...write, secrets: true } satisfies ToolEffects;
export const management = { ...write, authority: 'management' } satisfies ToolEffects;
export const secretManagement = { ...management, secrets: true } satisfies ToolEffects;
export const externalIrreversibleManagement = {
  ...management,
  changes: 'irreversible',
  reach: 'external',
} satisfies ToolEffects;
export const externalManagement = { ...management, reach: 'external' } satisfies ToolEffects;
export const externalSecretManagement = {
  ...externalManagement,
  secrets: true,
} satisfies ToolEffects;
export const destructiveManagement = {
  ...management,
  changes: 'irreversible',
} satisfies ToolEffects;
export const destructiveSecretManagement = {
  ...destructiveManagement,
  secrets: true,
} satisfies ToolEffects;
