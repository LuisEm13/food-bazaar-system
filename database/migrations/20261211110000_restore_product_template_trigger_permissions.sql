begin;

-- Direct admin template writes use this trigger to call the private configuration validator.
alter function bazaar_private.clean_product_configuration() security definer;

commit;
