const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
require('./ts-cjs-compat.cjs');
const ts = require('typescript');

function loadTypeScriptModule(relativePath, requireDependency = require) {
    const filename = path.join(__dirname, '..', '..', relativePath);
    const source = fs.readFileSync(filename, 'utf8');
    const output = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
        },
        fileName: filename,
    }).outputText;
    const loaded = { exports: {} };
    Function(
        'exports',
        'module',
        'require',
        '__filename',
        '__dirname',
        output,
    )(loaded.exports, loaded, requireDependency, filename, path.dirname(filename));
    return loaded.exports;
}

const jst = loadTypeScriptModule('client/src/core/jst.ts');
const options = loadTypeScriptModule('client/src/core/search/options.ts', id => (id === '../jst' ? jst : require(id)));
const route = loadTypeScriptModule('client/src/core/search/route.ts', id =>
    id === './options' ? options : id === '../jst' ? jst : require(id),
);
const timeRule = loadTypeScriptModule('client/src/core/search/timeRule.ts');
const sessionValues = new Map();
global.sessionStorage = {
    getItem: key => sessionValues.get(key) ?? null,
    setItem: (key, value) => sessionValues.set(key, String(value)),
    removeItem: key => sessionValues.delete(key),
};
const sessionHistory = loadTypeScriptModule('client/src/core/storage/sessionHistory.ts');
const searchStorage = loadTypeScriptModule('client/src/core/storage/search.ts', id =>
    id === './sessionHistory' ? sessionHistory : require(id),
);

test('program search links round trip guide filters and anime return information', () => {
    const parseLink = input =>
        route.parseProgramSearchRoute(
            new URL(route.createProgramSearchPath(input), 'https://example.test').searchParams,
        );
    const guide = parseLink({ keyword: '番組 & #1', channelIds: [101], genre: 0, subGenre: 0 });
    assert.equal(guide.autoSearch, true);
    assert.equal(guide.form.keyword, '番組 & #1');
    assert.deepEqual(guide.form.channelIds, [101]);
    assert.deepEqual(guide.form.genres, [0]);
    assert.deepEqual(guide.form.subGenres, ['0:0']);
    assert.deepEqual(guide.form.keywordFields, options.allKeywordFields);
    assert.equal(guide.animeReturnContext, null);

    const anime = { annictId: 13, mode: 'rerun', year: 2026, season: 'autumn' };
    const result = parseLink({
        keyword: '作品',
        channelIds: [202, 101],
        week: 4,
        genre: 7,
        startDate: '2026-10-05',
        anime,
    });
    assert.deepEqual(result.animeReturnContext, anime);
    assert.deepEqual(result.form.keywordFields, options.animeKeywordFields);
    assert.deepEqual(result.form.channelIds, [202, 101]);
    assert.equal(result.form.week, 4);
    assert.equal(result.form.startDate, '2026-10-05');
});

test('existing search URLs retain rule aliases and validate repeated filters and date ranges', () => {
    const routeState = route.parseProgramSearchRoute(
        new URLSearchParams(
            'rule=12&channelId=9&channelId=invalid&channelId=9&genre=7&genre=2&subGenre=0&week=128&startDate=2026-02-30&endTime=23:00',
        ),
    );
    assert.equal(routeState.ruleId, 12);
    assert.equal(routeState.autoSearch, false);
    assert.deepEqual(routeState.form.channelIds, [9, 9]);
    assert.deepEqual(routeState.form.genres, [7, 2]);
    assert.deepEqual(routeState.form.subGenres, []);
    assert.equal(routeState.form.week, 127);
    assert.equal(routeState.form.startDate, '');
    assert.equal(routeState.form.endTime, '23:00');
});

test('keyword searches restore the Vue default targets when every target is disabled', () => {
    const form = options.createDefaultSearchForm();
    form.keyword = 'include';
    form.ignoreKeyword = 'exclude';
    form.keywordFields = { caseSensitive: false, regexp: false, name: false, description: false, extended: false };
    form.ignoreFields = { caseSensitive: false, regexp: false, name: false, description: false, extended: false };
    const result = options.toSearchOption(form);
    assert.equal(result.name, true);
    assert.equal(result.description, true);
    assert.equal(result.extended, false);
    assert.equal(result.ignoreName, true);
    assert.equal(result.ignoreDescription, true);
    assert.equal(result.ignoreExtended, false);
});

test('search periods preserve minute precision in JST', () => {
    const form = options.createDefaultSearchForm();
    form.startDate = '2026-09-22';
    form.startTime = '18:30';
    form.endDate = '2026-09-23';
    form.endTime = '03:15';
    const option = options.toSearchOption(form);
    assert.deepEqual(option.searchPeriods, [
        {
            startAt: Date.UTC(2026, 8, 22, 9, 30),
            endAt: Date.UTC(2026, 8, 22, 18, 15),
        },
    ]);
    const restored = options.fromSearchOption(option);
    assert.equal(restored.startDate, form.startDate);
    assert.equal(restored.startTime, form.startTime);
    assert.equal(restored.endDate, form.endDate);
    assert.equal(restored.endTime, form.endTime);
});

test('search period times start empty and default to day boundaries only when dates are selected', () => {
    const form = options.createDefaultSearchForm();
    assert.equal(form.startTime, '');
    assert.equal(form.endTime, '');
    assert.equal(options.toSearchOption(form).searchPeriods, undefined);

    form.startDate = '2026-09-22';
    form.endDate = '2026-09-23';
    assert.equal(options.searchPeriodError(form), null);
    assert.deepEqual(options.toSearchOption(form).searchPeriods, [
        {
            startAt: Date.UTC(2026, 8, 21, 15),
            endAt: Date.UTC(2026, 8, 23, 14, 59),
        },
    ]);
    const restored = options.fromSearchOption({});
    assert.equal(restored.startTime, '');
    assert.equal(restored.endTime, '');
});

test('an invalid or reversed search period is rejected before searching', () => {
    const form = options.createDefaultSearchForm();
    form.startDate = '2026-02-30';
    assert.equal(options.searchPeriodError(form), '開始日時を正しく入力してください');
    form.startDate = '2026-09-22';
    form.startTime = '99:00';
    assert.equal(options.searchPeriodError(form), '開始日時を正しく入力してください');
    form.startDate = '2026-09-23';
    form.startTime = '03:00';
    form.endDate = '2026-09-22';
    form.endTime = '18:00';
    assert.equal(options.searchPeriodError(form), '開始日時は終了日時以前にしてください');
});

test('time rules reject equal endpoints and retain overnight ranges', () => {
    assert.throws(() => timeRule.timeRuleRangeSeconds('01:00', '01:00'), /開始時刻と終了時刻を変えてください/);
    assert.throws(() => timeRule.timeRuleRangeSeconds('1:00', '02:00'), /時刻を正しく入力してください/);
    assert.throws(() => timeRule.timeRuleRangeSeconds('24:00', '02:00'), /時刻を正しく入力してください/);
    assert.deepEqual(timeRule.timeRuleRangeSeconds('23:30', '00:30'), { start: 84_600, range: 3_600 });
});

test('editing a time rule keeps additional times and de-duplicates channels', () => {
    const result = timeRule.mergeTimeRuleConditions(
        102,
        { start: 7_200, range: 3_600, week: 4 },
        {
            channelIds: [101, 102, 103, 102],
            times: [
                { start: 3_600, range: 1_800, week: 2 },
                { start: 14_401, range: 1_801, week: 8 },
                { start: 21_602, range: 901, week: 16 },
            ],
        },
    );
    assert.deepEqual(result.channelIds, [102, 103]);
    assert.deepEqual(result.times, [
        { start: 7_200, range: 3_600, week: 4 },
        { start: 14_401, range: 1_801, week: 8 },
        { start: 21_602, range: 901, week: 16 },
    ]);
});

test('minute-based time rule inputs preserve unchanged second-precision endpoints', () => {
    const previous = { start: 7_201, range: 3_606, week: 2 };
    assert.deepEqual(timeRule.timeRuleRangeSeconds('02:00', '03:00', previous), { start: 7_201, range: 3_606 });
    assert.deepEqual(timeRule.timeRuleRangeSeconds('02:00', '04:00', previous), { start: 7_201, range: 7_199 });
    assert.deepEqual(timeRule.timeRuleRangeSeconds('02:30', '03:00', previous), { start: 9_000, range: 1_807 });
    assert.deepEqual(timeRule.timeRuleRangeSeconds('02:00', '02:00', { start: 7_201, range: 20, week: 2 }), {
        start: 7_201,
        range: 20,
    });
});

test('search history is restored only for the URL that created it', () => {
    const form = options.createDefaultSearchForm();
    form.keyword = 'first search';
    const snapshot = {
        routeSearch: '?keyword=first',
        form,
        submittedOption: options.toSearchOption(form),
    };
    sessionValues.set('searchHistory:history-key', JSON.stringify(snapshot));
    assert.equal(searchStorage.loadSearchHistory('history-key', '?keyword=other'), null);
    assert.equal(searchStorage.loadSearchHistory('history-key', '?keyword=first').form.keyword, 'first search');
});

test('saving a draft again keeps it among the latest 30 history entries', () => {
    sessionValues.clear();
    const snapshot = { routeSearch: '', form: options.createDefaultSearchForm(), submittedOption: null };
    for (let index = 0; index < 30; index++) searchStorage.saveSearchHistory(String(index), snapshot);
    searchStorage.saveSearchHistory('0', snapshot);
    searchStorage.saveSearchHistory('30', snapshot);
    assert.deepEqual(searchStorage.loadSearchHistory('0', ''), snapshot);
    assert.equal(searchStorage.loadSearchHistory('1', ''), null);
    assert.equal(JSON.parse(sessionValues.get('searchHistoryKeys')).length, 30);
    searchStorage.clearSearchHistory('0');
    assert.equal(searchStorage.loadSearchHistory('0', ''), null);
    assert.ok(!JSON.parse(sessionValues.get('searchHistoryKeys')).includes('0'));
});
