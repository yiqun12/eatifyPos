import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import useDynamicAttributes from './useDynamicAttributes';

function createEditor() {
  const root = createRoot(document.createElement('div'));
  const editor = {};
  function Editor(props) {
    editor.current = useDynamicAttributes(props);
    return null;
  }
  editor.render = props => act(() => {
    root.render(<StrictMode><Editor {...props} /></StrictMode>);
  });
  editor.close = () => act(() => root.unmount());
  return editor;
}

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; });
afterAll(() => { delete globalThis.IS_REACT_ACT_ENVIRONMENT; });

test('reading and switching products never writes, editing uses the latest menu', () => {
  const editor = createEditor();
  const onChange = jest.fn();
  const small = { type: 'small', price: 1 };
  const size = { isSingleSelected: true, variations: Object.freeze([small]) };
  const product = Object.freeze({ size: Object.freeze(size) });
  editor.render({ attributes: {}, onChange });
  editor.render({ attributes: product, onChange });
  expect(onChange).not.toHaveBeenCalled();
  act(() => editor.current.toggleMultiSelect('size', false));
  expect(onChange).toHaveBeenCalledWith({ size: { ...size, isSingleSelected: false } });
  expect(onChange).toHaveBeenCalledTimes(1);
  act(() => editor.current.deleteVariation('size', 0));
  expect(onChange).toHaveBeenLastCalledWith({});
  expect(size.variations).toEqual([small]);
  editor.close();
});

test('invalid prices do not write and editing a price preserves sibling options', () => {
  const editor = createEditor();
  const onChange = jest.fn();
  const other = { type: 'large', price: 2 };
  const variations = Object.freeze([{ type: 'small', price: 1 }, other]);
  editor.render({ attributes: { size: { variations, isSingleSelected: true } }, onChange });
  act(() => {
    editor.current.setCurrentAttribute('size');
    editor.current.setCurrentVariation({ type: 'small', price: '1.123' });
  });
  act(() => editor.current.addOrUpdateAttributeVariation());
  expect(onChange).not.toHaveBeenCalled();
  act(() => editor.current.setCurrentVariation({ type: 'small', price: '1.50' }));
  act(() => editor.current.addOrUpdateAttributeVariation());
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls[0][0].size.variations).toEqual([{ type: 'small', price: 1.5 }, other]);
  editor.close();
});

test('new product drafts still support adding and resetting attributes', () => {
  const editor = createEditor();
  editor.render({});
  act(() => editor.current.setCurrentVariation({ type: 'ice', price: '' }));
  act(() => editor.current.addOrUpdateAttributeVariation());
  expect(editor.current.attributes.Option.variations).toEqual([{ type: 'ice', price: 0 }]);
  act(() => editor.current.resetAttributes());
  expect(editor.current.attributes).toEqual({});
  editor.close();
});
