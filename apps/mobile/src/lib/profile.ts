// v0.45.1: the name and picture on the profile page. Kept on this phone only: there are no accounts yet, and
// the desktop doesn't know them. They stay when the phone is paired with another Vault, because they are the
// person's and not the Vault's.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';

const KEY = 'tesseract.profile';
const DIR = new Directory(Paths.document, 'profile');

export interface Profile {
  name: string;
  /** A file name in `files/profile/`; the folder's own path can change with an update. */
  picture: string | null;
}

let profile: Profile = { name: '', picture: null };
let loading: Promise<void> | null = null;
/** Set once something was changed here: a slow first read must not undo it. */
let changed = false;
const listeners = new Set<() => void>();

function publish(next: Profile): void {
  profile = next;
  listeners.forEach((listener) => listener());
}

function load(): Promise<void> {
  loading ??= AsyncStorage.getItem(KEY)
    .then((raw) => {
      if (!raw || changed) return;
      const stored = JSON.parse(raw) as Partial<Profile>;
      publish({
        name: typeof stored.name === 'string' ? stored.name : '',
        picture: typeof stored.picture === 'string' ? stored.picture : null,
      });
    })
    // Unreadable is the same as not filled in.
    .catch(() => {});
  return loading;
}

async function change(part: Partial<Profile>): Promise<void> {
  // The other half is only known once the stored one has been read.
  await load();
  changed = true;
  publish({ ...profile, ...part });
  await AsyncStorage.setItem(KEY, JSON.stringify(profile));
}

export function setProfileName(name: string): Promise<void> {
  return change({ name: name.trim() });
}

function removePicture(name: string | null): void {
  if (!name) return;
  try {
    const file = new File(DIR, name);
    if (file.exists) file.delete();
  } catch {
    // A picture nobody shows any more.
  }
}

/** Copies the picked picture in, then lets the old one go. Null removes it. */
export async function setProfilePicture(uri: string | null): Promise<void> {
  await load();
  const before = profile.picture;
  let picture: string | null = null;
  if (uri) {
    DIR.create({ idempotent: true, intermediates: true });
    // A new name each time, or the image cache would go on showing the old one.
    picture = `${Date.now()}.jpg`;
    await new File(uri).copy(new File(DIR, picture));
  }
  await change({ picture });
  removePicture(before);
}

export function profilePictureUri({ picture }: Profile): string | null {
  return picture ? new File(DIR, picture).uri : null;
}

/** The first letter, whole: a name can start with an emoji or a combined Devanagari letter. */
export function initialOf(name: string): string | null {
  const first = [...name.trim()][0];
  return first ? first.toLocaleUpperCase() : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void load();
  return () => {
    listeners.delete(listener);
  };
}

const current = () => profile;

export function useProfile(): Profile {
  return useSyncExternalStore(subscribe, current, current);
}
