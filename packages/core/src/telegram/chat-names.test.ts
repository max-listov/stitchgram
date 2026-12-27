import { expect, test } from 'bun:test';
import { nameDifference } from './chat-names';

test('a name is the same in the other alphabet, in another case and as one word', () => {
  const same: [string, ...string[]][] = [
    ['харбор', 'Harbor Support'],
    ['harbor', 'Харбор: поддержка'],
    ['Юлия', 'Yulia Example'],
    ['Julia', 'Юлия'],
    ['Макс', 'Max'],
    ['Щукин', 'Shchukin'],
    ['support HARBOR', 'Harbor Support'],
    ['harborsupport', 'Harbor Support'],
    ['harbor support', 'HarborSupport'],
    ['borsup', 'HarborSupport'],
    ['harbor_news', 'Something else', 'harbor_news'],
    ['Zoë', 'Zoe'],
    ['გამარჯობა', 'გამარჯობა'],
  ];
  for (const [typed, ...names] of same)
    expect([typed, nameDifference(typed, names)]).toEqual([typed, 0]);
});

test('a typing mistake is counted, also in the other alphabet', () => {
  for (const [typed, name, difference] of [
    ['харпор', 'Suport Harbor', 1],
    ['harobr', 'Suport Harbor', 1],
    ['hrbor', 'Suport Harbor', 1],
    ['harborr', 'Suport Harbor', 0],
    ['lighthauze', 'Lighthouse', 2],
  ] as const)
    expect([typed, nameDifference(typed, [name])]).toEqual([typed, difference]);
});

test('another name is no match', () => {
  for (const [typed, name] of [
    ['harbor', 'Garden'],
    ['tom', 'Tim'],
    ['tun', 'Suport Unity'],
    ['harbor garden', 'Harbor Support'],
    ['😀', 'Harbor'],
    ['harbor', '😀'],
    ['harbor', ''],
  ] as const)
    expect([typed, name, nameDifference(typed, [name, null])]).toEqual([
      typed,
      name,
      null,
    ]);
});
