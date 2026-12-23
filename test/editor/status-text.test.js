import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { liveText, countsText, gitHubText, saveText } from '../../editor/assets/js/status-text.js';

describe('status bar texts', () => {
  it('liveText: draft, live, changed, restricted, none', () => {
    assert.equal(liveText('draft'), 'Draft');
    assert.equal(liveText('live'), 'Live');
    assert.equal(liveText('live-changed'), 'Live · changes not yet updated');
    assert.equal(liveText('live', 'friends'), 'Live (friends)');
    assert.equal(liveText('live', 'private'), 'Live (private)');
    assert.equal(liveText('live', 'public'), 'Live');
    assert.equal(liveText('live-changed', 'friends'), 'Live (friends) · changes not yet updated');
    assert.equal(liveText('draft', 'private'), 'Draft');
    assert.equal(liveText(null), '');
  });

  it('countsText: words, characters and the reading time', () => {
    assert.equal(countsText({ words: 2140, characters: 12903, minutes: 10 }), '2,140 words · 12,903 characters · 10 min read');
  });

  it('countsText: with a selection', () => {
    assert.equal(countsText({ words: 2140, characters: 12903, minutes: 10, selection: { words: 84, characters: 501 } }),
      '84 of 2,140 words · 501 of 12,903 characters · 10 min read');
  });

  it('countsText: a note shows the Bluesky count in place of the reading time', () => {
    assert.equal(countsText({ words: 50, characters: 287, minutes: 1, bluesky: 287 }), '50 words · 287 characters · 287 / 300');
    assert.equal(countsText({ words: 0, characters: 0, minutes: 0, bluesky: 0 }), '0 words · 0 characters · 0 / 300');
    // A note whose count is not in yet: no reading time either
    assert.equal(countsText({ words: 50, characters: 287, minutes: 1, bluesky: null }), '50 words · 287 characters');
  });

  it('countsText: no reading time without words; one is singular', () => {
    assert.equal(countsText({ words: 0, characters: 0, minutes: 0 }), '0 words · 0 characters');
    assert.equal(countsText({ words: 1, characters: 1, minutes: 1 }), '1 word · 1 character · 1 min read');
    assert.equal(countsText({ words: 7, characters: 39, minutes: 1, selection: { words: 1, characters: 1 } }), '1 of 7 words · 1 of 39 characters · 1 min read');
  });

  it('gitHubText', () => {
    assert.equal(gitHubText(null), '');
    assert.equal(gitHubText('connected'), 'GitHub: connected');
    assert.equal(gitHubText('not-connected'), 'GitHub: not connected');
    assert.equal(gitHubText('not-pushed'), 'GitHub: not pushed');
    assert.equal(gitHubText('error', 'push failed'), 'Saved, but not backed up: push failed');
  });

  it('saveText: states, notices after Saved, errors keep their wording', () => {
    assert.equal(saveText('saving'), 'Saving…');
    assert.equal(saveText('saved'), 'Saved');
    assert.equal(saveText('saved', 'Removed x.'), 'Saved · Removed x.');
    assert.equal(saveText('unsaved'), 'Unsaved');
    assert.equal(saveText('conflict'), 'Changed on disk: see Settings');
    assert.equal(saveText('error', 'Not saved: title is required'), 'Not saved: title is required');
    assert.equal(saveText('error'), 'Not saved');
  });
});
