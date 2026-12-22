-- A bouquet now earns a loyalty stamp from Rs 150 (was Rs 300). Safe to run more than once.
alter table settings alter column min_price set default 150;
update settings set min_price = 150 where id = 1;
