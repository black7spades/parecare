/**
 * The label for an appointment: its title, then "with" the provider, unless
 * the title already names that provider. The API keeps the same rule in its
 * own lib/appointmentLabel.ts, so the screen reads the same as the email.
 *
 * Test list:
 *   "See Dr. Hamed Kordi" + "Dr. Hamed Kordi"                -> "See Dr. Hamed Kordi"
 *   "Autism Today with Dr. Carly Austen" + "Dr Carly Austen" -> "Autism Today with Dr. Carly Austen"
 *   "Cardiology review" + "Dr Anna Chen"                     -> "Cardiology review with Dr Anna Chen"
 *   "GP check" + "Dr"                                        -> "GP check with Dr"
 *   "Blood test" + null                                      -> "Blood test"
 */

// The same filler the API's lib/providerNames.ts sets aside when reading a name.
const FILLER = new Set([
  'the', 'and', 'of', 'at', 'in', 'on', 'a', 'an', 'for',
  'dr', 'drs', 'doctor', 'doctors', 'prof', 'professor', 'mr', 'mrs', 'ms', 'miss',
  'pty', 'ltd', 'limited', 'inc', 'group', 'co',
]);

/** The words in a name that matter, read the same way as the API's nameTokens(). */
function nameTokens(name: string): string[] {
  return [
    ...new Set(
      name
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w && !FILLER.has(w))
    ),
  ].sort();
}

export function appointmentLabel(title: string, providerName: string | null | undefined): string {
  const provider = providerName?.trim();
  if (!provider) return title;
  const providerWords = nameTokens(provider);
  if (providerWords.length > 0) {
    const titleWords = new Set(nameTokens(title));
    if (providerWords.every((w) => titleWords.has(w))) return title;
  }
  return `${title} with ${provider}`;
}
