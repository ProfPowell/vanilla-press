import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { folderTree, filterFiles, fileDetail, vscodeHref, sizeText, showRail } from '../../app/assets/js/examples-view.js';

const f = (address, size = 10) => ({ address, size, mtime: '2026-12-01T10:00:00.000Z' });

describe('examples view', () => {
  const files = [f('/examples/a.js'), f('/examples/sub/b.html'), f('/examples/sub/deep/c.css'), f('/examples/z.txt')];

  it('builds a folder tree: folders first, then files, sorted', () => {
    const tree = folderTree(files);
    assert.deepEqual(tree.folders.map((d) => d.name), ['examples']);
    const ex = tree.folders[0];
    assert.equal(ex.path, '/examples');
    assert.deepEqual(ex.folders.map((d) => d.name), ['sub']);
    assert.deepEqual(ex.files.map((x) => x.name), ['a.js', 'z.txt']);
    assert.equal(ex.files[0].address, '/examples/a.js');
    assert.deepEqual(ex.folders[0].folders[0].files.map((x) => x.name), ['c.css']);
    assert.equal(ex.count, 4);
  });
  it('a root served at / has its files at the top', () => {
    const tree = folderTree([f('/index.html'), f('/css/site.css')]);
    assert.deepEqual(tree.files.map((x) => x.name), ['index.html']);
    assert.deepEqual(tree.folders.map((d) => d.name), ['css']);
  });
  it('filters by address, ignoring case', () => {
    assert.deepEqual(filterFiles(files, 'SUB/').map((x) => x.address), ['/examples/sub/b.html', '/examples/sub/deep/c.css']);
    assert.equal(filterFiles(files, '  ').length, 4);
    assert.equal(filterFiles(files, 'nothing').length, 0);
  });
  it('formats a size', () => {
    assert.equal(sizeText(10), '10 bytes');
    assert.equal(sizeText(1), '1 byte');
    assert.equal(sizeText(2048), '2.0 KB');
    assert.equal(sizeText(1048576), '1.0 MB');
  });
  it('describes a selected file', () => {
    const d = fileDetail({ address: '/examples/a b.js', text: '<b>&</b>', size: 8, mtime: '2026-12-01T10:00:00.000Z', abs: '/Users/me/site/src/examples/a b.js' });
    assert.equal(d.address, '/examples/a b.js');
    assert.equal(d.sizeText, '8 bytes');
    assert.match(d.modified, /2026/);
    assert.equal(d.text, '<b>&</b>');
    assert.equal(d.vscode, 'vscode://file/Users/me/site/src/examples/a%20b.js');
  });
  it('no Open in VS Code without a path', () => {
    assert.equal(vscodeHref(null), null);
    assert.equal(vscodeHref('/x/y.js'), 'vscode://file/x/y.js');
  });
  it('the rail entry is hidden when there are no roots', () => {
    assert.equal(showRail([]), false);
    assert.equal(showRail(undefined), false);
    assert.equal(showRail([{ dir: 'src/examples', at: '/examples/' }]), true);
  });
});
