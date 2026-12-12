import { expect, it } from 'vitest';
import { mergeSongPages, sameRecording } from '@/lib/music-ids';
import { matchedTranslation, rankSearchSongs } from '@/lib/search-ranking';
import { songSummary } from '@/server/netease';
import { qqSong } from '@/server/qqmusic';

const aimer = songSummary({ id: 431259256, name: 'カタオモイ', ar: [{ name: 'Aimer' }], tns: ['单相思'], dt: 220000 });
const other = songSummary({ id: 2, name: '单相思', ar: [{ name: '其他' }], dt: 220000 });
it('uses translated names as exact titles while preserving provider rank and artist matching', () => {
  expect(rankSearchSongs('单相思', [other, aimer], [[aimer, other]])[0]).toBe(aimer);
  expect(rankSearchSongs('Ａｉｍｅｒ 单相思', [other, aimer], [[other, aimer]])[0]).toBe(aimer);
  expect(matchedTranslation('单相思 Aimer', aimer)).toBe('单相思');
  expect(matchedTranslation('カタオモイ', aimer)).toBeUndefined();
  expect(aimer.name).toBe('カタオモイ');
});
it('keeps translated names from both providers without merging tracks by translation', () => {
  const qq = qqSong({ mid: 'abc', name: 'カタオモイ', trans_name: '单恋', alias: ['单恋'], interval: 220, singer: [{ name: 'Aimer' }] });
  const version = songSummary({ id: 4, name: '单恋', ar: [{ name: 'Aimer' }], dt: 220000 });
  expect(sameRecording(qq, version)).toBe(false);
  const [song] = mergeSongPages([aimer], [{ ...qq, canonicalId: aimer.id }]);
  expect(song.titleAliases).toEqual(['单相思', '单恋']);
  expect(matchedTranslation('单恋', song)).toBe('单恋');
});
it('handles old metadata, empty fields and aliases already present in the title', () => {
  const song = songSummary({ name: 'Track (翻译)', id: 5, transNames: [null, '翻译'], alia: ['<em>别名</em>', '别名', {}] });
  expect(song.titleAliases).toEqual(['翻译', '别名']);
  expect(matchedTranslation('翻译', song)).toBeUndefined();
  expect(matchedTranslation('别名', song)).toBe('别名');
});
