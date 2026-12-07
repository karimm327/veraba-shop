-- Corrections produits (novembre 2026) : à lancer UNE fois sur la base en ligne (Aiven)
-- Le tee-shirt n° 1 est noir sur la photo ; les tee-shirts n° 2 et 3 sont affichés 22,99 € sur le site.
UPDATE products SET nom = 'Tee-Shirt Noir Classic', description = 'Édition Limitée', sku = 'TS-BLK-001' WHERE id = 1;
UPDATE product_variants SET couleur = 'Noir' WHERE product_id = 1;
UPDATE products SET prix = 2299 WHERE id IN (2, 3);
