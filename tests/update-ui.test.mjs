import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function render(project) {
  const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }) };
  const context = vm.createContext({
    React, URL, UP: 'row', TP: 'card', VP: 'section', dq: 'icon',
    document: { createElement: () => ({ dataset: {}, remove() {} }), head: { append() {} } }
  });
  vm.runInContext(readFileSync(new URL('../lib/native-panels.js', import.meta.url), 'utf8'), context);
  return context.__agyPanels({
    version: '2.12.0', project, t: value => value, options: () => ({ language: 'en' }),
    request: () => assert.fail('The About panel must not request update data')
  }).About();
}

function find(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.props?.['data-testid'] === id) return node;
  for (const child of [...(node.children || []), node.props?.label, node.props?.rightElement].flat()) {
    const match = find(child, id);
    if (match) return match;
  }
  return null;
}

test('Updates panel shows current version cleanly and validates project GitHub link',()=>{
  const project={name:'Antigravity Max',githubUrl:'https://github.com/wangbingnan136/agy-max'};
  const tree=render(project),rows=tree.children[0].children;
  assert.equal(rows.filter(row=>row?.type==='row').length,2);
  const anchor=find(tree,'agy-project-link');
  assert.equal(anchor.type,'a');assert.equal(anchor.children[0],project.name);
  assert.equal(anchor.props.href,project.githubUrl);assert.equal(anchor.props.target,'_blank');assert.equal(anchor.props.rel,'noopener noreferrer');
  assert.equal(find(rows[0],'agy-about-version').children[0],'v2.12.0');
  assert.equal(find(rows[1],'agy-check-update'),null);
  assert.equal(find(rows[1],'agy-auto-update'),null);
  assert.match(rows[1].props.description,/manually/i);
  assert.equal(find(tree,'agy-about-credits'),null);
});

test('Updates panel renders plain project name when GitHub link is missing or unsafe',()=>{
  for(const url of [undefined,'','javascript:alert(1)','data:text/html,test','https://user:secret@example.com/']){
    const tree=render({name:'Antigravity Max',githubUrl:url});
    assert.equal(find(tree,'agy-project-link'),null);
    const name=find(tree,'agy-project-name');assert.equal(name.type,'span');assert.equal(name.children[0],'Antigravity Max');assert.equal(name.props.href,undefined);
  }
});
