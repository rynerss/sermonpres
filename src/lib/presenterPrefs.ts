const PRESENTER_PREFS_KEY = 'sermonpres.presenterPrefs.v1';

export interface PresenterPrefs {
  backgroundType: 'solid' | 'gradient' | 'image';
  backgroundColor: string;
  backgroundImageUrl: string;
  textColor: string;
  accentColor: string;
  fontSize: number;
}

const DEFAULTS: PresenterPrefs = {
  backgroundType: 'solid',
  backgroundColor: '#14110d',
  backgroundImageUrl: '',
  textColor: '#fbf4e8',
  accentColor: '#e0a458',
  fontSize: 1,
};

export function loadPresenterPrefs(): PresenterPrefs {
  try {
    const raw = localStorage.getItem(PRESENTER_PREFS_KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return { ...DEFAULTS };
}

export function savePresenterPrefs(prefs: PresenterPrefs): void {
  try {
    localStorage.setItem(PRESENTER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}
