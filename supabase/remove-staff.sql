-- Removes a shop login completely and signs that person out everywhere.
-- Change the email, run. Their past actions stay in the Activity log with their name.
delete from auth.users where email = 'CHANGE@shop.local' returning email;
