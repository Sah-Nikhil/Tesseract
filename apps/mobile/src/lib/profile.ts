// v0.45.1: the name and picture on the profile page. Kept on this phone only: there are no accounts yet, and
// the desktop doesn't know them. They stay when the phone is paired with another Vault, because they are the
// person's and not the Vault's.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';

import { uuidv7 } from './uuid';

const KEY = 'tesseract.profile';
const DIR = new Directory(Paths.document, 'profile');

export interface Profile {
  name: string;
  /** A file name in `files/profile/`; the folder's own path can change with an update. */
  picture: string | null;
}

let profile: Profile = { name: '', picture: null };
let known = false;
const listeners = new Set<() => void>();

/** One thing at a time and in order: a picture still being copied must not land over a newer choice. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

function publish(next: Profile): void {
  profile = next;
  listeners.forEach((listener) => listener());
}

/** Throws when the store can't be read. That is not "nothing filled in", and is tried again the next time. */
async function read(): Promise<void> {
  if (known) return;
  const raw = await AsyncStorage.getItem(KEY);
  let stored: Partial<Profile> = {};
  try {
    stored = raw ? (JSON.parse(raw) as Partial<Profile>) : {};
  } catch {
    // Damaged: there is nothing left in it to keep.
  }
  known = true;
  publish({
    name: typeof stored.name === 'string' ? stored.name : '',
    picture: typeof stored.picture === 'string' ? stored.picture : null,
  });
}

/** Stored first and shown after, so what is on screen is what the next launch has. */
async function write(part: Partial<Profile>): Promise<void> {
  // The other half has to be known, or this would write over it.
  await read();
  const next = { ...profile, ...part };
  await AsyncStorage.setItem(KEY, JSON.stringify(next));
  publish(next);
}

export function setProfileName(name: string): Promise<void> {
  return inTurn(() => write({ name: name.trim() }));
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
export function setProfilePicture(uri: string | null): Promise<void> {
  return inTurn(async () => {
    await read();
    const before = profile.picture;
    let picture: string | null = null;
    if (uri) {
      DIR.create({ idempotent: true, intermediates: true });
      // A new name each time, or the image cache would go on showing the old one.
      picture = `${uuidv7()}.jpg`;
      await new File(uri).copy(new File(DIR, picture));
    }
    try {
      await write({ picture });
    } catch (e) {
      removePicture(picture);
      throw e;
    }
    removePicture(before);
  });
}

export function profilePictureUri({ picture }: Profile): string | null {
  return picture ? new File(DIR, picture).uri : null;
}

/** What a reader calls the first letter: with the signs and joined letters of an Indian script ("श्रे"), or all
 *  the parts of an emoji. By hand, because the phone's engine has no `Intl.Segmenter`. */
const FIRST =
  /^(?:[\u{1f1e6}-\u{1f1ff}]{2}|.(?:\p{M}|[\u{1f3fb}-\u{1f3ff}]|\u200d.|(?<=[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0c4d\u0ccd\u0d4d])\p{L})*)/su;

export function initialOf(name: string): string | null {
  const first = FIRST.exec(name.trim())?.[0];
  return first ? first.toLocaleUpperCase() : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void inTurn(read).catch(() => {});
  return () => {
    listeners.delete(listener);
  };
}

const current = () => profile;

export function useProfile(): Profile {
  return useSyncExternalStore(subscribe, current, current);
}
