-- =====================================================================
-- Collection Signature (« VARENBA » devant, grand VB dans le dos)
--   Veste zippée Signature (n° 25) : Noir, Bleu ciel — 49,99 €
--   Sweat col rond Signature (n° 26) : Noir — 39,99 €
-- + galerie de photos par couleur (devant, dos, détail…)
-- À lancer UNE fois sur Aiven, APRÈS migration-veste.sql.
-- =====================================================================
CREATE TABLE IF NOT EXISTS product_photos (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT UNSIGNED NOT NULL,
  couleur VARCHAR(100) NOT NULL,
  image VARCHAR(255) NOT NULL,
  ordre INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_photo (product_id, couleur, image)
);

INSERT INTO products (id, nom, description, prix, sku, image) VALUES
  (25, 'Veste zippée Signature', 'VARENBA devant · grand VB dans le dos', 4999, 'VZ-SIG', 'veste-sig-noir.webp'),
  (26, 'Sweat col rond Signature', 'VARENBA devant · grand VB dans le dos', 3999, 'SR-SIG', 'sweat-rond-noir.webp')
ON DUPLICATE KEY UPDATE nom = VALUES(nom);

INSERT IGNORE INTO product_couleurs (product_id, couleur, hex, image, ordre) VALUES
  (25, 'Noir', '#111111', 'veste-sig-noir.webp', 1),
  (25, 'Bleu ciel', '#a9cbe6', 'veste-sig-bleu.webp', 2),
  (26, 'Noir', '#111111', 'sweat-rond-noir.webp', 1);

INSERT IGNORE INTO product_photos (product_id, couleur, image, ordre) VALUES
  (25, 'Noir', 'veste-sig-noir.webp', 1),
  (25, 'Noir', 'veste-sig-noir-dos.webp', 2),
  (25, 'Bleu ciel', 'veste-sig-bleu.webp', 1),
  (25, 'Bleu ciel', 'veste-sig-bleu-dos.webp', 2),
  (25, 'Bleu ciel', 'veste-sig-bleu-ensemble.webp', 3),
  (26, 'Noir', 'sweat-rond-noir.webp', 1),
  (26, 'Noir', 'sweat-rond-noir-dos.webp', 2),
  (26, 'Noir', 'sweat-rond-noir-ensemble.webp', 3),
  (26, 'Noir', 'etiquette-noir.webp', 4);

INSERT INTO product_variants (product_id, couleur, taille, stock)
SELECT pc.product_id, pc.couleur, t.taille, 5 FROM product_couleurs pc
CROSS JOIN (SELECT 'XS' AS taille UNION ALL SELECT 'S' UNION ALL SELECT 'M' UNION ALL SELECT 'L' UNION ALL SELECT 'XL' UNION ALL SELECT 'XXL') t
WHERE pc.product_id IN (25, 26)
  AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = pc.product_id AND v.couleur = pc.couleur AND v.taille = t.taille);
