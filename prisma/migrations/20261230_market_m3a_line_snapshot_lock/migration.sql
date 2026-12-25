-- Fixer Market M3a: the title, SKU and type saved on an order line can't change either.
-- Replaces the function only. The trigger from 20261229_market_m3a_orders already calls it.
CREATE OR REPLACE FUNCTION "market_order_line_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."termsSnapshot", NEW."termsHash", NEW."unitPriceCents", NEW."grossCents", NEW."platformFeeCents", NEW."fixedFeeShareCents", NEW."quantity", NEW."listingId", NEW."variantId", NEW."titleSnapshot", NEW."skuSnapshot", NEW."type")
     IS DISTINCT FROM
     (OLD."termsSnapshot", OLD."termsHash", OLD."unitPriceCents", OLD."grossCents", OLD."platformFeeCents", OLD."fixedFeeShareCents", OLD."quantity", OLD."listingId", OLD."variantId", OLD."titleSnapshot", OLD."skuSnapshot", OLD."type") THEN
    RAISE EXCEPTION 'MarketOrderLine: the item, price, quantity, fee and terms cannot change after the order is made';
  END IF;
  RETURN NEW;
END;
$$;
