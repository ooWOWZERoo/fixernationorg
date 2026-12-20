// Which parts of a member's public profile are filled in. Counts only what the
// form itself asks for (photo, username, headline, about you, location); no
// scoring rules beyond "is it filled in".

export interface ProfileFields {
  username: string;
  headline: string;
  bio: string;
  location: string;
  avatarUrl: string;
}

export interface ProfileStep {
  id: keyof ProfileFields;
  label: string;
  href: string;
}

const STEPS: ProfileStep[] = [
  { id: "avatarUrl", label: "Add a photo", href: "#profile-photo" },
  { id: "username", label: "Choose a username", href: "#username" },
  { id: "headline", label: "Write a headline", href: "#headline" },
  { id: "bio", label: "Tell people about you", href: "#bio" },
  { id: "location", label: "Add your location", href: "#location" },
];

export function profileCompleteness(fields: ProfileFields): {
  done: number;
  total: number;
  missing: ProfileStep[];
} {
  const missing = STEPS.filter((s) => fields[s.id].trim() === "");
  return { done: STEPS.length - missing.length, total: STEPS.length, missing };
}
