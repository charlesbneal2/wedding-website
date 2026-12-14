-- RSVP rules self-check. Run AFTER schema.sql: SQL Editor -> New query -> paste -> Run.
--
-- NOTHING IS SAVED. Everything runs inside one block that always ends with an
-- error, and an error undoes every change the block made. So the result is
-- always shown as an "error":
--   "RSVP SELF-CHECK PASSED. Nothing was saved."  -> all good
--   "RSVP SELF-CHECK FAILED: <which rule>"         -> tell Claude/Charles
-- Test households use made-up Zz surnames so they can't collide with real guests.
do $$
declare
  pham uuid; nguyen1 uuid; nguyen2 uuid; vo uuid; n int;
  failed text := '';
begin
  insert into public.addresses (name, email, address1, city, state, zip, country, invited)
    values ('Lan & Minh Zzpham', 'zz-pham@example.test', '1 Test St', 'Houston', 'TX', '77072-1234', 'United States', 2)
    returning id into pham;
  insert into public.addresses (name, email, address1, city, state, zip, country, invited)
    values ('Bao Zznguyen', null, '2 Test St', 'Houston', 'TX', '77072', 'United States', 1)
    returning id into nguyen1;
  insert into public.addresses (name, email, address1, city, state, zip, country, invited)
    values ('Mai Zznguyen', 'zz-mai@example.test', '3 Test St', 'Houston', 'TX', '77072', 'United States', 4)
    returning id into nguyen2;
  insert into public.addresses (name, email, address1, city, state, zip, country, invited)
    values (U&'Anh Zzv\00F5', /* "Zzv" + o-tilde, escaped so copy-paste can't garble it */ 'zz-vo@example.test', '4 Test St', 'Toronto', 'ON', 'M5V 2T6', 'Canada', 2)
    returning id into vo;

  -- Lookup
  if (select count(*) from public.find_invitation(p_email => '  ZZ-PHAM@Example.test ')) <> 1
     or (select id from public.find_invitation(p_email => 'zz-pham@example.test')) <> pham then
    failed := failed || 'email lookup ignores case/spaces; ';
  end if;
  if (select id from public.find_invitation(p_last_name => 'zzpham', p_zip => '77072')) is distinct from pham then
    failed := failed || '5-digit ZIP finds a ZIP+4 household; ';
  end if;
  if (select count(*) from public.find_invitation(p_last_name => 'ZZNGUYEN', p_zip => '77072')) <> 2 then
    failed := failed || 'two same-surname households are both found; ';
  end if;
  if (select id from public.find_invitation(p_last_name => 'zzvo', p_zip => 'm5v2t6')) is distinct from vo then
    failed := failed || 'accents and postal-code spacing are ignored; ';
  end if;
  if (select count(*) from public.find_invitation(p_last_name => 'zzpham', p_zip => '99999')) <> 0
     or (select count(*) from public.find_invitation(p_last_name => 'zzph', p_zip => '77072')) <> 0
     or (select count(*) from public.find_invitation(p_email => 'nobody@example.test')) <> 0
     or (select count(*) from public.find_invitation()) <> 0 then
    failed := failed || 'wrong ZIP, partial surname, unknown email and blank lookups find nothing; ';
  end if;

  -- Replies
  insert into public.rsvps (address_id, name, email, attending, party)
    values (pham, 'Lan Zzpham', 'zz-pham@example.test', true, 2);
  insert into public.rsvps (address_id, name, email, attending, party)
    values (nguyen1, 'Bao Zznguyen', 'zz-bao@example.test', false, 0);
  begin
    insert into public.rsvps (address_id, name, email, attending, party)
      values (nguyen1, 'Bao Zznguyen', 'zz-bao@example.test', true, 2);
    failed := failed || 'party over the invited count is rejected; ';
  exception when check_violation then null;
  end;
  begin
    insert into public.rsvps (address_id, name, email, attending, party)
      values (pham, 'Lan Zzpham', 'zz-pham@example.test', true, 0);
    failed := failed || 'accepting with 0 guests is rejected; ';
  exception when check_violation then null;
  end;
  begin
    insert into public.rsvps (address_id, name, email, attending, party)
      values (pham, 'Lan Zzpham', 'zz-pham@example.test', false, 1);
    failed := failed || 'declining with guests is rejected; ';
  exception when check_violation then null;
  end;
  begin
    insert into public.rsvps (address_id, name, email, attending, party)
      values (gen_random_uuid(), 'Stranger', 'zz-stranger@example.test', true, 1);
    failed := failed || 'reply for an unknown household is rejected; ';
  exception when foreign_key_violation then null;
  end;
  begin
    delete from public.addresses where id = pham;
    failed := failed || 'deleting a household with replies is blocked; ';
  exception when foreign_key_violation then null;
  end;

  -- Who may do what (before launch: guests nothing, admins everything)
  set local role anon;
  begin
    perform public.find_invitation(p_email => 'zz-pham@example.test');
    failed := failed || 'signed-out visitors cannot look up households before launch; ';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.rsvps (address_id, name, email, attending, party)
      values (pham, 'Zz Guest', 'zz-guest@example.test', true, 1);
    failed := failed || 'signed-out visitors cannot reply before launch; ';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.addresses;
    get diagnostics n = row_count;
    if n > 0 then failed := failed || 'signed-out visitors cannot read addresses; '; end if;
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.addresses (name, email, address1, city, state, zip, country, invited)
      values ('Zz Sneaky', 'zz-sneaky@example.test', '5 Test St', 'Houston', 'TX', '77072', 'United States', 10);
    failed := failed || 'the public address form cannot set the invited count; ';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.addresses (name, address1, city, state, zip, country)
      values ('Zz No Email', '6 Test St', 'Houston', 'TX', '77072', 'United States');
    failed := failed || 'the public address form must include an email; ';
  exception when insufficient_privilege then null;
  end;
  insert into public.addresses (name, email, address1, city, state, zip, country)
    values ('Zz Public Form', 'zz-public@example.test', '7 Test St', 'Houston', 'TX', '77072', 'United States');
  reset role;
  if (select invited from public.addresses where name = 'Zz Public Form') <> 2 then
    failed := failed || 'public address submissions get the default invited count of 2; ';
  end if;

  set local role authenticated;
  if (select count(*) from public.find_invitation(p_email => 'zz-mai@example.test')) <> 1 then
    failed := failed || 'signed-in admins can look up households; ';
  end if;
  insert into public.rsvps (address_id, name, email, attending, party)
    values (nguyen2, 'Mai Zznguyen', 'zz-mai@example.test', true, 4);
  insert into public.addresses (name, address1, city, state, zip, country, invited)
    values ('Zz Admin Added', '8 Test St', 'Houston', 'TX', '77072', 'United States', 3);
  if (select count(*) from public.rsvps r join public.addresses a on a.id = r.address_id
      where a.name like '%Zz%') <> 3 then
    failed := failed || 'signed-in admins can read replies with their households; ';
  end if;
  reset role;

  if failed <> '' then
    raise exception 'RSVP SELF-CHECK FAILED: %', failed;
  end if;
  raise exception 'RSVP SELF-CHECK PASSED. Nothing was saved.';
end $$;
