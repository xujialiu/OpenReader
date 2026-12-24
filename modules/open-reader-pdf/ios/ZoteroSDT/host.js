// The upstream browser worker consults these build flags outside Gecko.
globalThis.PDFJSDev = { test: () => false, eval: () => '' };

// The app also runs on iOS 17. These APIs appeared in later WebKit releases.
if (!Promise.withResolvers) {
  Promise.withResolvers = function () {
    let resolve, reject;
    const promise = new this((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
}
if (!Promise.try) {
  Promise.try = function (action, ...args) {
    return new this(resolve => resolve(action(...args)));
  };
}
if (!Uint8Array.fromBase64) {
  Uint8Array.fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
}
if (!Uint8Array.prototype.toBase64) {
  // eslint-disable-next-line no-extend-native -- upstream expects this API in its private WebKit realm
  Uint8Array.prototype.toBase64 = function () {
    const pieces = [];
    for (let i = 0; i < this.length; i += 8192) {
      pieces.push(String.fromCharCode(...this.subarray(i, i + 8192)));
    }
    return btoa(pieces.join(''));
  };
}

async function localBytes(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Could not read a PDF structure resource.');
  return new Uint8Array(await response.arrayBuffer());
}

globalThis.readDocument = async function (hash) {
  let missingModelAsset;
  const structure = await globalThis.worker.openReaderStructure(await localBytes('input.pdf'), {
    contentType: 'application/pdf', password: '', sourceHash: hash,
    async dataProvider(path) {
      try { return await localBytes(path); }
      catch (error) {
        if (path.startsWith('block-seg/') || path.startsWith('onnx/')) missingModelAsset = error;
        throw error;
      }
    },
  });
  if (missingModelAsset) throw missingModelAsset;
  if (structure.metadata?.processor?.version !== 14 || !Array.isArray(structure.content)) {
    throw new Error('Could not prepare PDF reading order.');
  }
  return JSON.stringify(structure);
};
