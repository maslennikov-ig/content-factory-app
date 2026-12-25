import type { Integrations } from '../calendar.context';

export function automationTargets(
  channels: Integrations[] | undefined,
  saved: { id?: string }[] | undefined,
  mode: string
) {
  const available =
    channels?.filter((channel) => channel.identifier !== 'youtube') ?? [];
  const selected = available.filter((channel) =>
    saved?.some(({ id }) => !!id && id === channel.id)
  );
  // An empty list means all channels on the server. Keep an invalid legacy
  // selection blocked until the user explicitly chooses new targets.
  const valid =
    mode === 'all'
      ? !saved?.length
      : selected.length > 0 && selected.length === saved?.length;
  return { available, selected, valid };
}
