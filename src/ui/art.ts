import type { Person } from '../sim/types';
import { bossFace, heritageOfSurname, HERITAGES, sitterFromSeed } from '../sim/heritage';
import thickenedIcons from '../../public/art/icons-small/index.json';

/**
 * Where the delivered artwork lives and how the interface names it. Every
 * image the game loads goes through here, so a missing file has one place to
 * fall back from and the manifest in public/art stays the single inventory.
 */

export const ART_ROOT = `${import.meta.env.BASE_URL}art`;

export function art(path: string): string {
  return `${ART_ROOT}/${path}`;
}

const THICKENED = new Set<string>(thickenedIcons);
/** At or below this size a thin glyph uses its thickened small variant. */
export const SMALL_ICON_PX = 20;

const ICON_ALIASES: Record<string, string> = {
  'orders/driveBy': 'orders/hijack',
  'vehicles/panelVan': 'vehicles/truck',
  'vehicles/touringSedan': 'vehicles/coupe',
  'vehicles/armoredLimo': 'vehicles/coupe',
};

/** One of the engraved glyphs in public/art/icons, by "group/name". Thin glyphs
 * have a thickened variant for small sizes. */
export function iconUrl(name: string, size = Infinity): string {
  const resolved = ICON_ALIASES[name] ?? name;
  return size <= SMALL_ICON_PX && THICKENED.has(resolved) ? art(`icons-small/${resolved}.png`) : art(`icons/${resolved}.png`);
}

const MALE_PORTRAITS = 64;
const FEMALE_PORTRAITS = 32;
export const POLICE_MALE_PORTRAITS = 8;
export const POLICE_FEMALE_PORTRAITS = 2;
export const FBI_MALE_PORTRAITS = 4;
export const FBI_FEMALE_PORTRAITS = 1;

/** The painted studio sitter for a person: law enforcement uses dedicated 1930s uniform/badge pools; everyone else uses the studio pool. */
export function portraitUrl(person: Pick<Person, 'portrait' | 'female'> & Partial<Pick<Person, 'role'>>): string {
  const n = Math.abs(person.portrait | 0);
  if (person.role === 'policeChief') {
    return art(`portraits/police/chief-${person.female ? 'f' : 'm'}-01.png`);
  }
  if (person.role === 'police') {
    const count = person.female ? POLICE_FEMALE_PORTRAITS : POLICE_MALE_PORTRAITS;
    return art(`portraits/police/${person.female ? 'f' : 'm'}-${String(1 + (n % count)).padStart(2, '0')}.png`);
  }
  if (person.role === 'fbiHead') {
    return person.female ? art('portraits/fbi/f-01.png') : art('portraits/fbi/head-m-01.png');
  }
  if (person.role === 'fbi') {
    const count = person.female ? FBI_FEMALE_PORTRAITS : FBI_MALE_PORTRAITS;
    return art(`portraits/fbi/${person.female ? 'f' : 'm'}-${String(1 + (n % count)).padStart(2, '0')}.png`);
  }
  if (person.female) return art(`portraits/f/f-${String(1 + (n % FEMALE_PORTRAITS)).padStart(2, '0')}.png`);
  return art(`portraits/m/m-${String(1 + (n % MALE_PORTRAITS)).padStart(2, '0')}.png`);
}

/** Specialists and civic court/hall officials use the painted nationality studio set matched to their surname when possible. */
export function specialistPortraitUrl(person: Pick<Person, 'name' | 'portrait' | 'female' | 'role'>): string | undefined {
  if (!['accountant', 'lawyer', 'judge', 'da', 'mayor'].includes(person.role)) return undefined;
  const surname = person.name.trim().split(/\s+/).at(-1) ?? '';
  const heritage = heritageOfSurname(surname) ?? HERITAGES[Math.abs(person.portrait | 0) % HERITAGES.length].id;
  return art(`portraits/nationality/${bossFace(heritage, person.female, sitterFromSeed(person.portrait))}.png`);
}

/** A gang boss's painted heritage portrait (P3b), when the person has one. */
export function bossPortraitUrl(face: string | undefined): string | undefined {
  return face ? art(`portraits/nationality/${face}.png`) : undefined;
}

/** Mastheads in the same order as NEWSPAPER_NAMES. */
export const MASTHEADS = ['press/masthead-herald.png', 'press/masthead-post.png', 'press/masthead-tribune.png', 'press/masthead-times.png'].map(art);

/** Press photographs by news section; the week picks one. */
export const SECTION_PHOTOS: Record<string, string[]> = {
  crime: ['press/photo-shopfront-wrecked.jpg', 'press/photo-fire.jpg'].map(art),
  law: ['press/photo-raid.jpg', 'press/photo-courthouse-steps.jpg'].map(art),
  politics: ['press/photo-city-hall.jpg', 'press/photo-rally.jpg'].map(art),
  deaths: ['press/photo-funeral.jpg'].map(art),
  charity: ['press/photo-soup-kitchen.jpg'].map(art),
  business: ['press/photo-bank.jpg', 'press/photo-docks.jpg'].map(art),
  city: ['press/photo-rally.jpg', 'press/photo-docks.jpg', 'press/photo-city-hall.jpg'].map(art),
};
SECTION_PHOTOS.front = [...SECTION_PHOTOS.crime, ...SECTION_PHOTOS.law, ...SECTION_PHOTOS.politics, ...SECTION_PHOTOS.business];

export function pressPhoto(section: string, seed: number): string | null {
  const list = SECTION_PHOTOS[section];
  if (!list || !list.length) return null;
  return list[Math.abs(seed) % list.length];
}

export function crestUrl(color: string): string {
  return art(`crests/${color}.png`);
}

/** The painted elevation on a site's papers. */
export function thumbUrl(cls: string, state: string): string {
  const key = state === 'destroyed' ? 'destroyed' : cls;
  return art(`city/thumbs/${key}.png`);
}

const cache = new Map<string, Promise<HTMLImageElement>>();

/** Load an image once and share it; rejects if the file is not there. */
export function loadImage(src: string): Promise<HTMLImageElement> {
  let p = cache.get(src);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => { cache.delete(src); reject(new Error(`missing ${src}`)); };
      img.src = src;
    });
    cache.set(src, p);
  }
  return p;
}
