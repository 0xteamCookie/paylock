import { describe, expect, it } from 'vitest';
import { dur, mask, money, moneyList, parseMajor, shortCode, sumMoney } from './format';

describe('money', () => {
  it('formats minor units with the currency symbol', () => {
    expect(money(842000, 'GBP')).toBe('£8,420.00');
    expect(money(396050, 'EUR')).toBe('€3,960.50');
    expect(money(725000, 'USD')).toBe('$7,250.00');
  });
  it('uses Indian grouping for INR', () => {
    expect(money(10859186, 'INR')).toBe('₹1,08,591.86');
    expect(money(74223770, 'INR')).toBe('₹7,42,237.70');
  });
  it('puts the sign before the symbol', () => {
    expect(money(-75000, 'GBP')).toBe('-£750.00');
  });
});

describe('moneyList', () => {
  it('sums per currency in a fixed order', () => {
    const list = [
      { amount: 725000, currency: 'USD' as const },
      { amount: 842000, currency: 'GBP' as const },
      { amount: 128400, currency: 'GBP' as const },
      { amount: 1235000, currency: 'EUR' as const },
    ];
    expect(sumMoney(list)).toEqual([{ currency: 'GBP', amount: 970400 }, { currency: 'EUR', amount: 1235000 }, { currency: 'USD', amount: 725000 }]);
    expect(moneyList(list)).toBe('£9,704.00 + €12,350.00 + $7,250.00');
  });
  it('says none for an empty list', () => {
    expect(moneyList([])).toBe('none');
  });
});

describe('helpers', () => {
  it('parses whole-unit input', () => {
    expect(parseMajor('25,000')).toBe(2500000);
    expect(parseMajor('10.5')).toBe(1050);
    expect(parseMajor('-3')).toBeNull();
    expect(parseMajor('abc')).toBeNull();
  });
  it('masks accounts and shortens IBANs', () => {
    expect(mask('GB15MIDL40051512345678')).toBe('…5678');
    expect(shortCode('GB15MIDL40051512345678')).toBe('GB15…5678');
    expect(shortCode('021000021')).toBe('021000021');
    expect(shortCode('KKBK0440613')).toBe('KKBK0440613');
  });
  it('formats durations', () => {
    expect(dur(46000)).toBe('46 s');
    expect(dur(360000)).toBe('6 min');
    expect(dur(undefined)).toBe('…');
  });
});
