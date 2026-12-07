-- =====================================================================
-- Le sweat à capuche (n° 10) devient le « Sweat à capuche Signature » noir
-- (VARENBA devant, grand VB dans le dos). Gris et Kaki sont retirés.
-- À lancer UNE fois sur Aiven, APRÈS migration-signature.sql.
-- =====================================================================
UPDATE products SET nom = 'Sweat à capuche Signature', description = 'VARENBA devant · grand VB dans le dos',
  sku = 'SC-SIG', image = 'sweat-cap-sig-noir.webp' WHERE id = 10;

DELETE FROM product_couleurs WHERE product_id = 10 AND couleur IN ('Gris', 'Kaki');
UPDATE product_couleurs SET image = 'sweat-cap-sig-noir.webp', ordre = 1 WHERE product_id = 10 AND couleur = 'Noir';
DELETE FROM product_variants WHERE product_id = 10 AND couleur IN ('Gris', 'Kaki');

INSERT IGNORE INTO product_photos (product_id, couleur, image, ordre) VALUES
  (10, 'Noir', 'sweat-cap-sig-noir.webp', 1),
  (10, 'Noir', 'veste-sig-noir-dos.webp', 2);
