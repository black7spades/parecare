/**
 * The label for an appointment: its title, then "with" the provider, unless
 * the title already names that provider. The web app keeps the same rule in
 * lib/appointmentLabel.ts, so the email reads the same as the screen.
 *
 * Test list:
 *   "See Dr. Hamed Kordi" + "Dr. Hamed Kordi"                -> "See Dr. Hamed Kordi"
 *   "Autism Today with Dr. Carly Austen" + "Dr Carly Austen" -> "Autism Today with Dr. Carly Austen"
 *   "Cardiology review" + "Dr Anna Chen"                     -> "Cardiology review with Dr Anna Chen"
 *   "GP check" + "Dr"                                        -> "GP check with Dr"
 *   "Blood test" + null                                      -> "Blood test"
 */
import { nameTokens } from './providerNames';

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
