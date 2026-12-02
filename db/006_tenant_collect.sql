-- Whether the daily run collects for the people this tenant tracks.
-- Off for the demo tenants: their invented names ("Нэр дэвшигч А" = "Candidate A")
-- would match real election news and waste labelling.
alter table tenant add column collect boolean not null default true;
update tenant set collect = false where slug like 'demo-%';
