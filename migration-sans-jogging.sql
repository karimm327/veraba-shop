-- Le jogging (n° 11) est retiré de la vente (à lancer UNE fois sur Aiven, après les autres)
DELETE FROM avis WHERE product_id = 11;
DELETE FROM product_photos WHERE product_id = 11;
DELETE FROM product_couleurs WHERE product_id = 11;
DELETE FROM products WHERE id = 11;
