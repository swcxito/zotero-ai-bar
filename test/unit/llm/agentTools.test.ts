import { assert } from 'chai';
import { grepInText, grepInTextPaginated } from '../../../src/utils/textSearch';
import { addPaperSchema, askUserSchema, globSchema, grepSchema, readSchema, searchPapersSchema, treeSchema } from '../../../src/utils/agentSchemas';

describe('agent tools text search and schemas', function () {
  it('matches literal and regex queries in text with pagination', function () {
    const sampleText = 'Introduction\nThis paper proposes a novel method.\nResults show 95% accuracy.\nConclusion';

    let results = grepInText(sampleText, 'ACCURACY', false, 10);
    assert.equal(results.length, 1);
    assert.equal(results[0].line, 3);

    results = grepInText('a\na\na\na', 'a', false, 2);
    assert.equal(results.length, 2);

    results = grepInText(sampleText, 'xyz', false, 10);
    assert.equal(results.length, 0);

    results = grepInText(sampleText, '\\d+%', true, 10);
    assert.equal(results.length, 1);

    results = grepInText('price is $5', '$5', false, 10);
    assert.equal(results.length, 1);

    const paginationText = Array.from({ length: 120 }, (_, index) => `match ${index}`).join('\n');
    const firstPage = grepInTextPaginated(paginationText, 'match', false, 50, 0);
    assert.equal(firstPage.excerpts.length, 50);
    assert.equal(firstPage.nextOffset, 50);
    assert.equal(firstPage.remaining, 70);

    const lastPage = grepInTextPaginated(paginationText, 'match', false, 50, 100);
    assert.equal(lastPage.excerpts.length, 20);
    assert.isFalse(lastPage.truncated);
  });

  it('validates ask_user, grep, read, glob, tree, and paper schemas', function () {
    const validOption = [
      { label: 'Option A', description: 'First choice.' },
      { label: 'Option B', description: 'Second choice.' },
    ];
    assert.isTrue(askUserSchema.safeParse({ questions: [{ question: 'What do you want to do?', options: validOption }] }).success);
    assert.isFalse(
      askUserSchema.safeParse({
        questions: Array.from({ length: 6 }, (_, i) => ({ question: `Q${i}`, options: validOption })),
      }).success
    );
    assert.isFalse(
      askUserSchema.safeParse({
        questions: [{ question: 'What?', options: [{ label: 'Only one', description: 'Too few options.' }] }],
      }).success
    );

    assert.isFalse(grepSchema.safeParse({}).success);
    assert.isTrue(grepSchema.safeParse({ pattern: 'test', useRegex: true, maxResults: 10 }).success);
    assert.isFalse(grepSchema.safeParse({ pattern: 'test', maxResults: 501 }).success);

    assert.isTrue(readSchema.safeParse({ itemId: 123, startLine: 1, endLine: 100 }).success);
    assert.isFalse(readSchema.safeParse({ itemId: 123, startLine: 0 }).success);
    assert.isFalse(readSchema.safeParse({ itemId: 123, pageNumber: 0 }).success);
    assert.isFalse(readSchema.safeParse({ itemId: 123, contextLines: 11 }).success);

    assert.isFalse(globSchema.safeParse({}).success);
    assert.isFalse(globSchema.safeParse({ query: 'x', limit: 0 }).success);
    assert.isTrue(globSchema.safeParse({ query: 'x', limit: 25 }).success);
    assert.isFalse(globSchema.safeParse({ query: 'x', limit: 100 }).success);

    assert.isTrue(treeSchema.safeParse({}).success);
    assert.isTrue(treeSchema.safeParse({ rootCollectionPath: ['Parent', 'Child'], depth: 3 }).success);
    assert.isTrue(treeSchema.safeParse({ rootCollectionKey: 'ABC123', depth: 3, includeItems: true, itemLimit: 200 }).success);
    assert.isFalse(treeSchema.safeParse({ rootCollectionPath: [] }).success);
    assert.isFalse(treeSchema.safeParse({ depth: 0 }).success);
    assert.isFalse(treeSchema.safeParse({ depth: 6 }).success);
    assert.isFalse(treeSchema.safeParse({ itemLimit: 0 }).success);
    assert.isFalse(treeSchema.safeParse({ itemLimit: 201 }).success);

    assert.isTrue(searchPapersSchema.safeParse({ title: 'Attention Is All You Need' }).success);
    assert.isFalse(searchPapersSchema.safeParse({ title: '   ' }).success);
    assert.isFalse(searchPapersSchema.safeParse({ title: 'Paper', limit: 11 }).success);

    assert.isTrue(addPaperSchema.safeParse({ doi: '10.1000/example', title: 'Example paper' }).success);
    assert.isTrue(addPaperSchema.safeParse({ doi: 'https://doi.org/10.1000/example', title: 'Example paper' }).success);
    assert.isFalse(addPaperSchema.safeParse({ doi: 'not-a-doi', title: 'Example paper' }).success);
    assert.isFalse(addPaperSchema.safeParse({ doi: '10.1000/example', title: '' }).success);
  });
});
