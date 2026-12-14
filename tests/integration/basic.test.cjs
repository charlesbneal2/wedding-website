const assert = require('node:assert/strict');
const { before, after, afterEach, test } = require('node:test');
const { startBrowser } = require('./browser.cjs');

let page;

function installFixtures() {
  const backend = window.testBackend = {
    submissions: [], mode: 'success', edits: [], deletes: [], inserts: [], lookups: [],
    signedIn: !location.search.includes('signed-out'), saveFails: false, reads: 0,
    records: [
      { id: 'guest-1', created_at: '2026-10-29T14:00:00Z', name: 'Example Guest',
        email: 'guest@example.test', address1: '12345 Very Long Example Boulevard Near the Beautiful Gardens and the Historic Town Square Building Number Eight',
        address2: 'Unit 12', city: 'Houston', state: 'TX', zip: '77001', country: 'United States', invited: 2 },
      { id: 'guest-2', created_at: '2026-10-28T15:00:00Z', name: 'Second Guest',
        email: 'second@example.test', address1: '1 Short Street', address2: '',
        city: 'Houston', state: 'TX', zip: '77001', country: 'United States', invited: 2 },
    ],
    rsvps: [
      { id: 'reply-2', created_at: '2026-12-02T10:00:00Z', address_id: 'guest-1', addresses: { name: 'Example Guest' },
        name: 'Example Guest', email: 'guest@example.test', attending: true, party: 2,
        guest_names: 'Example and Friend', dietary: '', note: '' },
      { id: 'reply-1', created_at: '2026-12-01T10:00:00Z', address_id: 'guest-1', addresses: { name: 'Example Guest' },
        name: 'Example Guest', email: 'guest@example.test', attending: false, party: 0,
        guest_names: '', dietary: '', note: '' },
    ],
    // find_invitation fixture: a few households and how guests find them.
    lookup({ p_email = '', p_last_name = '', p_zip = '' }) {
      const pham = { id: 'h-pham', name: 'Lan & Minh Pham', invited: 2 };
      const solo = { id: 'h-solo', name: 'Bao Tran', invited: 1 };
      const nguyens = [{ id: 'h-mai', name: 'Mai Nguyen', invited: 4 }, { id: 'h-bao', name: 'Bao Nguyen', invited: 2 }];
      if (p_email === 'lan@example.test') return [pham];
      if (p_email === 'solo@example.test') return [solo];
      if (p_last_name.toLowerCase() === 'nguyen' && p_zip === '77072') return nguyens;
      if (p_last_name.toLowerCase() === 'pham' && p_zip === '77072') return [pham];
      return [];
    },
  };
  window.testErrors = [];
  window.addEventListener('error', event => { if (event.message) window.testErrors.push(event.message); });
  window.addEventListener('unhandledrejection', event => window.testErrors.push(String(event.reason)));
  window.testAssert = (condition, message) => { if (!condition) throw new Error(message); };
  window.fetch = async (input, options) => {
    const url = new URL(input, location.href);
    if (url.pathname === '/rest/v1/addresses') {
      backend.submissions.push(JSON.parse(options.body));
      if (backend.mode === 'pending') return new Promise(resolve => { backend.complete = resolve; });
      return new Response(null, { status: backend.mode === 'failure' ? 500 : 201 });
    }
    if (url.pathname.endsWith('places:autocomplete')) {
      return new Response(JSON.stringify({ suggestions: [
        { placePrediction: { placeId: 'fixture', text: { text: '123 Example Street, Canada' } } },
      ] }));
    }
    if (url.pathname === '/v1/places/fixture') {
      return new Response(JSON.stringify({ addressComponents: [
        { types: ['street_number'], longText: '123', shortText: '123' },
        { types: ['route'], longText: 'Example Street', shortText: 'Example St' },
        { types: ['locality'], longText: 'Toronto', shortText: 'Toronto' },
        { types: ['administrative_area_level_1'], longText: 'Ontario', shortText: 'ON' },
        { types: ['postal_code'], longText: 'M5V 2T6', shortText: 'M5V 2T6' },
        { types: ['country'], longText: 'Canada', shortText: 'CA' },
      ] }));
    }
    throw new Error(`Unexpected API request in an isolated test: ${url}`);
  };
  const rows = table => table === 'rsvps' ? backend.rsvps : backend.records;
  window.supabase = { createClient: () => ({
    from: table => ({
      select: () => ({ order: async () => {
        backend.reads++;
        return { data: rows(table), error: null };
      } }),
      insert: row => {
        const result = (async () => {
          backend.inserts.push({ table, row });
          if (backend.mode === 'pending') await new Promise(resolve => { backend.complete = resolve; });
          if (backend.mode === 'failure') return { data: null, error: { message: 'Fixture insert failure' } };
          return { data: [{ id: `new-${backend.inserts.length}`, created_at: '2026-12-13T12:00:00Z', ...row }], error: null };
        })();
        result.select = () => result;
        return result;
      },
      update: patch => ({ eq: (_, id) => ({ select: async () => {
        if (backend.saveFails) return { data: null, error: { message: 'Fixture save failure' } };
        backend.edits.push(patch);
        const record = rows(table).find(record => record.id === id);
        Object.assign(record, patch);
        return { data: [record], error: null };
      } }) }),
      delete: () => ({ eq: (_, id) => ({ select: async () => {
        if (backend.deleteRestricted) return { data: null, error: { code: '23503', message: 'Fixture foreign key' } };
        const record = rows(table).find(record => record.id === id);
        backend.deletes.push(id);
        if (table === 'rsvps') backend.rsvps = backend.rsvps.filter(record => record.id !== id);
        else backend.records = backend.records.filter(record => record.id !== id);
        return { data: [record], error: null };
      } }) }),
    }),
    rpc: async (name, args) => {
      backend.lookups.push({ name, args });
      if (backend.lookupFails) return { data: null, error: { message: 'Fixture lookup failure' } };
      return { data: backend.lookup(args), error: null };
    },
    auth: {
      onAuthStateChange(callback) {
        backend.authChanged = callback;
        queueMicrotask(() => callback('INITIAL_SESSION', backend.signedIn ? { user: { id: 'admin-fixture' } } : null));
      },
      getSession: async () => ({ data: { session: backend.signedIn ? { user: { id: 'admin-fixture' }, access_token: 'fixture' } : null } }),
      signOut() { backend.signedIn = false; backend.authChanged('SIGNED_OUT', null); },
    },
  }) };
  window.tick = () => new Promise(resolve => setTimeout(resolve, 30));
  window.fillAddress = () => {
    const form = document.querySelector('form[data-form=address]');
    for (const [name, value] of Object.entries({
      name: 'Example Guest', email: 'guest@example.test', address1: '123 Example Street',
      city: 'Houston', state: 'TX', zip: '77001', country: 'United States',
    })) form.elements[name].value = value;
    return form;
  };
}

before(async () => {
  page = await startBrowser();
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installFixtures.toString()})();` });
});
after(async () => { if (page) await page.close(); });
afterEach(async () => {
  if (page) assert.deepEqual(await page.evaluate(() => window.testErrors), []);
});

for (const width of [1440, 390]) {
  test(`address validation, pending save, retry, confirmation and Back at ${width}px`, async () => {
    await page.viewport(width);
    await page.navigate('/save-the-date/#address');
    await page.waitFor(() => document.body.dataset.exited === 'true');
    await page.evaluate(async () => {
      const assert = window.testAssert, backend = window.testBackend;
      const form = document.querySelector('form[data-form=address]');
      const thanks = document.querySelector('.address-thanks');
      form.requestSubmit();
      assert(!backend.submissions.length && thanks.hidden, 'Invalid addresses bypass native validation');
      window.fillAddress();
      backend.mode = 'failure';
      form.requestSubmit();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(!form.hidden && thanks.hidden && !form.querySelector('.error').hidden &&
        form.elements.name.value === 'Example Guest', 'Failure clears data or shows success');
      backend.mode = 'pending';
      form.requestSubmit();
      assert(!form.hidden && thanks.hidden && form.querySelector('[type=submit]').disabled, 'Pending save shows success');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      assert(backend.submissions.length === 2, 'Pending address can be sent twice');
      backend.complete(new Response(null, { status: 201 }));
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(form.hidden && !thanks.hidden && document.activeElement === thanks, 'Successful save does not focus confirmation');
      const section = document.querySelector('#address').getBoundingClientRect();
      assert(section.top <= 1 && section.bottom >= innerHeight - 1, 'Confirmation exposes the previous photograph');
      const dancers = [...thanks.querySelectorAll('.address-thanks-cat img')];
      await Promise.all(dancers.map(image => image.decode()));
      assert(new DOMMatrix(getComputedStyle(dancers[1].parentElement).transform).a === -1, 'Orange cat is not reflected');
      const dance = thanks.querySelector('.address-thanks-heading').getAnimations()[0];
      assert(dance, 'Shared dance animation is missing');
      dance.pause();
      for (let frame = 0; frame < 4; frame++) {
        dance.currentTime = 560 * frame / 4 + 1;
        await new Promise(resolve => requestAnimationFrame(resolve));
        assert(dancers.every(image => Math.abs(new DOMMatrix(getComputedStyle(image).transform).e +
          frame * image.getBoundingClientRect().width / 4) < 1), 'Dancing cats show different frames');
      }
      document.querySelector('[data-address-back]').click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      assert(!form.hidden && thanks.hidden && scrollY === 0 &&
        document.activeElement === document.querySelector('.entrance-hero'), 'Back does not return to the opening photo');
      assert(form.elements.name.value === '' && form.elements.country.value === 'United States' &&
        backend.submissions.length === 2, 'Back fails to reset or resends information');
      assert(getComputedStyle(document.querySelector('.curtain-intro')).display === 'none', 'Back replays the curtain');
      assert(document.documentElement.scrollWidth <= innerWidth, 'Form overflows the viewport');
    });
  });

  test(`country-aware state suggestions, keyboard/touch, Places and reset at ${width}px`, async () => {
    await page.viewport(width);
    await page.navigate('/save-the-date/#address');
    await page.waitFor(() => document.body.dataset.exited === 'true');
    await page.evaluate(async () => {
      const assert = window.testAssert;
      const state = document.querySelector('#state'), country = document.querySelector('#country');
      const list = document.querySelector('#state-suggestions');
      const type = value => { state.value = value; state.dispatchEvent(new Event('input', { bubbles: true })); };
      const key = value => state.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
      const setCountry = value => { country.value = value; country.dispatchEvent(new Event('input', { bubbles: true })); };
      state.focus();
      const height = state.form.offsetHeight;
      type('tex');
      assert(list.textContent === 'TX' && !list.hidden && state.form.offsetHeight === height, 'Name suggestions change the layout or show full names');
      key('ArrowDown'); key('Enter');
      assert(state.value === 'TX' && list.hidden && !window.testBackend.submissions.length, 'Keyboard selection submits the form');
      type('new'); key('ArrowUp');
      assert(list.lastChild.getAttribute('aria-selected') === 'true', 'ArrowUp does not select the last result');
      key('ArrowDown');
      assert(list.firstChild.getAttribute('aria-selected') === 'true', 'Arrow navigation does not wrap');
      key('Escape');
      assert(list.hidden && !state.hasAttribute('aria-activedescendant'), 'Escape leaves an active suggestion');
      type('california'); state.blur();
      assert(state.value === 'CA', 'Fully typed state does not normalize');
      setCountry('Canada'); type('ont');
      assert(list.textContent === 'ON' && state.required, 'Canadian province suggestions are incorrect');
      setCountry('Australia'); type('new south');
      assert(list.textContent === 'NSW', 'Australian state suggestions are incorrect');
      setCountry('United Kingdom'); type('Greater London'); state.blur();
      assert(state.value === 'Greater London' && !state.required && list.hidden, 'Other countries cannot use free text');
      const street = document.querySelector('#address1');
      street.value = '123 Example';
      street.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 300));
      street.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      street.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(country.value === 'Canada' && state.value === 'ON' && state.required, 'Places does not update region rules');
      const form = window.fillAddress();
      setCountry('Singapore');
      state.value = '';
      form.requestSubmit();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(window.testBackend.submissions[0].state === 'N/A' && form.hidden, 'International addresses without a region cannot save');
      document.querySelector('[data-address-back]').click();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(state.required && state.value === '' && country.value === 'United States' &&
        list.hidden && !list.children.length, 'Reset leaves stale region rules');
      state.focus();
      state.scrollIntoView({ block: 'center', behavior: 'instant' });
      type('tex');
    });
    const point = await page.evaluate(() => {
      const box = document.querySelector('#state-suggestions li').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    if (width <= 600) {
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    }
    await page.waitFor(() => document.querySelector('#state').value === 'TX' && document.querySelector('#state-suggestions').hidden);
  });
}

test('mobile reduced motion keeps confirmation cats static', async () => {
  await page.viewport(390, 844, true);
  await page.navigate('/save-the-date/#address');
  await page.waitFor(() => document.body.dataset.exited === 'true');
  await page.evaluate(async () => {
    window.fillAddress().requestSubmit();
    await new Promise(resolve => setTimeout(resolve, 30));
    const thanks = document.querySelector('.address-thanks');
    window.testAssert(!thanks.hidden && thanks.getAnimations({ subtree: true }).length === 0,
      'Reduced motion still animates confirmation');
    window.testAssert(document.documentElement.scrollWidth <= innerWidth, 'Mobile confirmation overflows');
  });
});

test('signed-out admin page shows login without loading addresses', async () => {
  await page.viewport(1440);
  await page.navigate('/admin/?signed-out');
  await page.waitFor(() => !document.querySelector('#login').hidden);
  assert.equal(await page.evaluate(() => document.querySelector('#app').hidden &&
    window.testBackend.reads === 0 && !document.querySelector('#rows').children.length), true);
});

for (const width of [1440, 390]) {
  test(`admin fixed Street width, scrolling, filtering, edits and receipt time at ${width}px`, async () => {
    await page.viewport(width);
    await page.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Chicago' });
    await page.navigate('/admin/');
    await page.waitFor(() => document.querySelectorAll('#rows tr').length === 2);
    const point = await page.evaluate(async () => {
      await document.fonts.ready;
      const input = document.querySelector('.street-cell input'), box = input.getBoundingClientRect();
      window.originalStreetWidth = box.width;
      if (innerWidth > 700) {
        const main = document.querySelector('main').getBoundingClientRect();
        const padding = parseFloat(getComputedStyle(document.body).paddingLeft);
        window.testAssert(Math.abs(main.left - padding) < 1 &&
          Math.abs(main.right - (innerWidth - padding)) < 1, 'Desktop table does not use the available page width');
        const original = input.value;
        input.value = '1234 Example Street Lane';
        window.testAssert(input.scrollWidth <= input.clientWidth + 2, 'Street column cannot show a typical 24-character address');
        input.value = original;
        window.testAssert(input.value.length > 24 && input.maxLength !== 24, 'Street display width truncates stored addresses');
      }
      const date = document.querySelector('td.date');
      window.testAssert(date.textContent === new Date('2026-10-29T14:00:00Z').toLocaleString() &&
        date.title.includes('2026-10-29T14:00:00.000Z'), 'Received is not the original timestamp in local time');
      return { x: box.left + 10, y: box.top + 10 };
    });
    if (width > 700) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      await page.evaluate(() => {
        const input = document.querySelector('.street-cell input');
        window.testAssert(Math.abs(input.getBoundingClientRect().width - window.originalStreetWidth) < 1, 'Hover still resizes Street');
        input.focus();
      });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    } else await page.evaluate(() => document.querySelector('.street-cell input').focus());
    await page.evaluate(async () => {
      const assert = window.testAssert;
      const input = document.querySelector('.street-cell input'), scroll = document.querySelector('.scroll');
      if (innerWidth > 700) {
        assert(Math.abs(input.getBoundingClientRect().width - window.originalStreetWidth) < 1, 'Keyboard focus still resizes Street');
        assert(input.parentElement.nextElementSibling.getBoundingClientRect().left >= input.getBoundingClientRect().right,
          'Street overlaps the next column');
        input.focus();
        input.value += ' Additional Building';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        assert(Math.abs(input.getBoundingClientRect().width - window.originalStreetWidth) < 1 &&
          input.value.endsWith('Additional Building'), 'Editing resizes Street or truncates its value');
        scroll.scrollLeft = 200;
        assert(scroll.scrollLeft > 0 && scroll.tabIndex === 0, 'Table cannot scroll horizontally');
      }
      assert(document.documentElement.scrollWidth <= innerWidth, 'Table breaks the mobile page width');
      const received = document.querySelector('td.date').textContent;
      input.value = '123 Updated Example Street';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      window.testBackend.saveFails = true;
      document.querySelector('.actions button').click();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(input.classList.contains('changed') && document.querySelector('#msg').textContent.includes('Not saved'),
        'Failed edits do not preserve unsaved changes and report failure');
      window.testBackend.saveFails = false;
      document.querySelector('.actions button').click();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(window.testBackend.edits.length === 1 && !input.classList.contains('changed') &&
        !('created_at' in window.testBackend.edits[0]) && document.querySelector('td.date').textContent === received,
        'Saving edits changes the Received timestamp or leaves changes unsaved');
      input.blur();
      assert(innerWidth <= 700 || Math.abs(input.getBoundingClientRect().width - window.originalStreetWidth) < 1,
        'Street column changes width after blur');
      const filter = document.querySelector('#filter');
      filter.value = 'Second Guest';
      filter.dispatchEvent(new Event('input', { bubbles: true }));
      assert(document.querySelectorAll('#rows tr').length === 1, 'Filtering is broken');
      window.confirm = () => false;
      document.querySelector('.actions .danger').click();
      assert(!window.testBackend.deletes.length, 'Canceling deletion still deletes a row');
      window.confirm = () => true;
      document.querySelector('.actions .danger').click();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert(window.testBackend.deletes.length === 1 && !document.querySelector('#rows').children.length,
        'Confirmed deletion does not update the table');
    });
  });
}

test('signed-out RSVP page keeps the holding view and never looks anyone up', async () => {
  await page.viewport(390, 844);
  await page.navigate('/rsvp/?signed-out');
  await page.evaluate(async () => {
    await window.tick();
    const assert = window.testAssert;
    assert(!document.querySelector('[data-rsvp-holding]').hidden &&
      document.querySelector('[data-rsvp-preview]').hidden, 'Guests can see the RSVP preview');
    assert(document.body.textContent.includes('RSVP opens soon') && !window.testBackend.lookups.length,
      'Holding page changed or a lookup ran');
  });
});

for (const width of [1440, 390]) {
  test(`RSVP by last name and ZIP: validation, decline/accept, failure, confirmation and start over at ${width}px`, async () => {
    await page.viewport(width, 900);
    await page.navigate('/rsvp/');
    await page.waitFor(() => !document.querySelector('[data-rsvp-preview]').hidden);
    await page.evaluate(async () => {
      const assert = window.testAssert, backend = window.testBackend;
      const find = document.querySelector('form[data-rsvp-find]');
      const reply = document.querySelector('form[data-form=rsvp]');
      const thanks = document.querySelector('[data-rsvp-thanks]');
      await document.fonts.ready;
      assert(document.body.className === 'evening-page' && document.querySelector('[data-rsvp-holding]').hidden,
        'Signed-in admins do not see the preview');
      assert(document.documentElement.scrollWidth <= innerWidth, 'RSVP page overflows the viewport');
      find.requestSubmit();
      assert(!backend.lookups.length, 'Empty lookup bypasses native validation');
      assert(document.activeElement !== find.elements.email && find.elements.email.disabled &&
        !find.elements.last_name.disabled, 'Lookup does not start with last name and ZIP');
      find.elements.last_name.value = 'Pham';
      find.elements.zip.value = '77072';
      find.requestSubmit();
      await window.tick();
      assert(backend.lookups[0].args.p_last_name === 'Pham' && !('p_email' in backend.lookups[0].args), 'Wrong first lookup');
      assert(find.hidden && !reply.hidden, 'Matching last name and ZIP does not open the reply');
      assert(reply.querySelector('[data-household]').textContent === 'Lan & Minh Pham', 'Household name missing');
      assert([...reply.elements.party.options].map(o => o.value).join() === '1,2', 'Guests are not capped at the invited count');
      assert(reply.elements.email.value === '' && document.activeElement === reply.elements.name,
        'Email prefilled without an email lookup, or name not focused');
      reply.elements.email.value = 'lan@example.test';
      reply.requestSubmit();
      assert(!backend.inserts.length, 'Incomplete reply bypasses native validation');
      reply.elements.name.value = 'Lan Pham';
      const decline = reply.querySelector('[value=no]');
      decline.click();
      const attending = reply.querySelector('[data-if-attending]');
      assert(attending.hidden && reply.elements.party.disabled && reply.elements.dietary.disabled, 'Declining keeps guest fields');
      backend.mode = 'failure';
      reply.requestSubmit();
      await window.tick();
      assert(!reply.hidden && thanks.hidden && !reply.querySelector('[data-error]').hidden &&
        reply.elements.name.value === 'Lan Pham', 'Failure clears the reply or shows success');
      backend.mode = 'pending';
      reply.querySelector('[value=yes]').click();
      assert(!attending.hidden && !reply.elements.party.disabled, 'Accepting does not restore guest fields');
      reply.elements.party.value = '2';
      reply.elements.dietary.value = 'Minh: shellfish allergy';
      reply.requestSubmit();
      reply.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      assert(backend.inserts.length === 2 && thanks.hidden, 'Pending reply can be sent twice or shows success early');
      backend.complete();
      await window.tick();
      const row = backend.inserts[1].row;
      assert(backend.inserts[1].table === 'rsvps' && row.address_id === 'h-pham' && row.attending === true &&
        row.party === 2 && row.dietary === 'Minh: shellfish allergy' && row.email === 'lan@example.test', 'Wrong reply saved');
      assert(reply.hidden && !thanks.hidden && document.activeElement === thanks &&
        thanks.textContent.includes("We can't wait to celebrate with you."), 'Confirmation missing');
      assert(thanks.querySelectorAll('.address-thanks-cat img').length === 2, 'Confirmation cats missing');
      assert(document.documentElement.scrollWidth <= innerWidth, 'Confirmation overflows the viewport');
      thanks.querySelector('[data-change-reply]').click();
      assert(!reply.hidden && thanks.hidden && !reply.querySelector('[type=submit]').disabled &&
        reply.elements.name.value === 'Lan Pham', 'Change my reply does not reopen the filled reply');
      reply.querySelector('[data-not-you]').click();
      assert(!find.hidden && reply.hidden && find.elements.last_name.value === '' && reply.elements.name.value === '' &&
        document.activeElement === find.elements.last_name, 'Not you does not start over');
    });
  });
}

test('RSVP falls back to email, picks between households, blocks misses, and handles a party of one', async () => {
  await page.viewport(390, 844);
  await page.navigate('/rsvp/');
  await page.waitFor(() => !document.querySelector('[data-rsvp-preview]').hidden);
  await page.evaluate(async () => {
    const assert = window.testAssert, backend = window.testBackend;
    const find = document.querySelector('form[data-rsvp-find]');
    const reply = document.querySelector('form[data-form=rsvp]');
    const thanks = document.querySelector('[data-rsvp-thanks]');
    find.elements.last_name.value = 'Nguyen';
    find.elements.zip.value = '77072';
    find.requestSubmit();
    await window.tick();
    const choices = find.querySelectorAll('[data-choices] input');
    assert(choices.length === 2 && find.querySelector('[type=submit]').textContent === 'Continue', 'Several matches give no choice');
    const before = backend.lookups.length;
    find.requestSubmit();
    assert(backend.lookups.length === before && !find.hidden, 'Continue works without picking a household');
    choices[1].click();
    find.requestSubmit();
    assert(reply.querySelector('[data-household]').textContent === 'Bao Nguyen' &&
      reply.elements.party.options.length === 2 && backend.lookups.length === before, 'Picked household not used');
    reply.querySelector('[data-not-you]').click();
    find.elements.last_name.value = 'Smith';
    find.elements.zip.value = '00000';
    find.requestSubmit();
    await window.tick();
    assert(!find.querySelector('[data-by-email]').hidden && !find.querySelector('[data-name-miss]').hidden &&
      find.elements.last_name.disabled && document.activeElement === find.elements.email && reply.hidden,
      'Last name and ZIP miss does not offer email');
    find.elements.email.value = 'unknown@example.test';
    find.requestSubmit();
    await window.tick();
    assert(backend.lookups.at(-1).args.p_email === 'unknown@example.test' &&
      !find.querySelector('[data-miss]').hidden && reply.hidden, 'An email miss does not block replying');
    backend.lookupFails = true;
    find.requestSubmit();
    await window.tick();
    assert(!find.querySelector('[data-error]').hidden && find.querySelector('[data-miss]').hidden, 'Lookup failure not reported');
    backend.lookupFails = false;
    reply.querySelector('[data-not-you]').click();
    find.querySelector('[data-use-email]').click();
    assert(!find.querySelector('[data-by-email]').hidden && find.querySelector('[data-name-miss]').hidden &&
      find.querySelector('[data-use-email]').hidden, 'Use email instead does not switch the lookup');
    find.elements.email.value = 'solo@example.test';
    find.requestSubmit();
    await window.tick();
    assert(reply.elements.email.value === 'solo@example.test', 'Email lookup does not carry the email over');
    assert(reply.querySelector('[data-party]').hidden && reply.elements.party.value === '1', 'Party of one still asks for a count');
    reply.elements.name.value = 'Bao Tran';
    reply.querySelector('[value=no]').click();
    reply.elements.note.value = 'Congratulations!';
    reply.requestSubmit();
    await window.tick();
    const row = backend.inserts.at(-1).row;
    assert(row.attending === false && row.party === 0 && row.guest_names === '' && row.note === 'Congratulations!' &&
      row.address_id === 'h-solo', 'Decline saved wrongly');
    assert(thanks.textContent.includes("We'll miss you"), 'Decline confirmation wrong');
    assert(document.documentElement.scrollWidth <= innerWidth, 'RSVP flow overflows the phone viewport');
  });
});

for (const width of [1440, 390]) {
  test(`admin RSVPs tab: households, replaced replies, summary, edits and tab switching at ${width}px`, async () => {
    await page.viewport(width);
    await page.navigate('/admin/#rsvps');
    await page.waitFor(() => document.querySelectorAll('#rows tr').length === 2);
    await page.evaluate(async () => {
      const assert = window.testAssert, backend = window.testBackend;
      const summary = document.querySelector('#summary');
      assert(summary.textContent === 'Attending: 2 guests (1 household) · Declined: 0 · Awaiting reply: 1',
        `Wrong summary: ${summary.textContent}`);
      const [current, old] = document.querySelectorAll('#rows tr');
      assert(!current.classList.contains('replaced') && old.classList.contains('replaced') &&
        old.querySelector('td.date').textContent.endsWith('Replaced'), 'Older reply not marked as replaced');
      assert(current.querySelector('td.household').textContent === 'Example Guest', 'Household name missing');
      assert(document.querySelector('#add').hidden && document.querySelector('#page-link').getAttribute('href') === '/rsvp/',
        'RSVP tab shows address tools');
      const attending = current.querySelector('select'), party = current.querySelector('input[type=number]');
      attending.value = 'false';
      attending.dispatchEvent(new Event('input', { bubbles: true }));
      party.value = '0';
      party.dispatchEvent(new Event('input', { bubbles: true }));
      current.querySelector('.actions button').click();
      await window.tick();
      const edit = backend.edits.at(-1);
      assert(edit.attending === false && edit.party === 0 && Object.keys(edit).length === 2, 'Edits not typed correctly');
      assert(summary.textContent === 'Attending: 0 guests (0 households) · Declined: 1 · Awaiting reply: 1', 'Summary not updated');
      assert(document.documentElement.scrollWidth <= innerWidth, 'RSVP table breaks the page width');
      document.querySelector('.tabs a[href="#addresses"]').click();
    });
    await page.waitFor(() => document.querySelectorAll('#rows tr').length === 2 && !document.querySelector('#add').hidden);
    await page.evaluate(() => {
      window.testAssert(document.querySelector('#summary').hidden &&
        [...document.querySelectorAll('#head th')].some(th => th.textContent === 'Invited') &&
        document.querySelector('.tabs a[aria-current]').hash === '#addresses', 'Addresses tab not restored');
    });
  });
}

test('admin adds a household without email and cannot delete one with replies', async () => {
  await page.viewport(1440);
  await page.navigate('/admin/');
  await page.waitFor(() => document.querySelectorAll('#rows tr').length === 2);
  await page.evaluate(async () => {
    const assert = window.testAssert, backend = window.testBackend;
    document.querySelector('#add').click();
    document.querySelector('#add').click();
    const row = document.querySelector('#rows tr.new');
    assert(document.querySelectorAll('#rows tr.new').length === 1 && document.activeElement === row.querySelector('input'),
      'Add household not focused or added twice');
    row.querySelector('.actions button').click();
    await window.tick();
    assert(!backend.inserts.length && document.querySelector('#msg').textContent.includes('required'), 'Blank household saved');
    const inputs = row.querySelectorAll('input');
    const set = (label, value) => { row.querySelector(`[aria-label="${label}"]`).value = value; };
    set('Name', 'Grandma Vo'); set('Street', '1 Family Rd'); set('City', 'Houston'); set('State', 'TX'); set('ZIP', '77072');
    assert(inputs.length && row.querySelector('[aria-label="Invited"]').value === '2', 'Invited does not default to 2');
    row.querySelector('.actions button').click();
    await window.tick();
    const saved = backend.inserts[0];
    assert(saved.table === 'addresses' && saved.row.email === null && saved.row.invited === 2 &&
      saved.row.country === 'United States', 'New household saved wrongly');
    assert(document.querySelectorAll('#rows tr').length === 3 && !document.querySelector('#rows tr.new'), 'Table not updated');
    backend.deleteRestricted = true;
    window.confirm = () => true;
    document.querySelector('#rows tr:last-child .danger').click();
    await window.tick();
    assert(document.querySelector('#msg').textContent.startsWith("Can't delete: this household has RSVPs") &&
      document.querySelectorAll('#rows tr').length === 3, 'Delete with replies not explained');
  });
});
