'use strict';
importScripts('/cv.js');
self.onmessage = ({ data: { id, op, image, options } }) => {
  try {
    if (op === 'detect') return self.postMessage({ id, result: self.CV.detectDocument(image) });
    const { data, width, height } = self.CV.scan(image, options);
    self.postMessage({ id, result: { data, width, height } }, [data.buffer]);
  } catch (e) {
    self.postMessage({ id, error: e.message });
  }
};
