/* Pastilles de couleur sous les cartes : survol/clic → la photo de la carte change,
   et le lien de la carte ouvre la page produit directement sur cette couleur. */
(function () {
  document.querySelectorAll(".vbc-pastilles").forEach(zone => {
    const carte = zone.closest("[data-carte]") || zone.parentElement;
    const img = carte.querySelector("img[data-carte-img]");
    const liens = carte.querySelectorAll("a[data-carte-lien]");
    const pastilles = zone.querySelectorAll(".vbc-pa");
    const choisir = pa => {
      pastilles.forEach(p => p.classList.toggle("on", p === pa));
      if (img && pa.dataset.img) img.src = pa.dataset.img;
      liens.forEach(a => { a.href = pa.getAttribute("href"); });
    };
    pastilles.forEach(pa => {
      pa.addEventListener("mouseenter", () => choisir(pa));
      pa.addEventListener("focus", () => choisir(pa));
    });
    // On précharge les photos pour que le survol soit instantané
    pastilles.forEach(pa => { if (pa.dataset.img) { const i = new Image(); i.src = pa.dataset.img; } });
  });
})();

/* Survol de la photo d'une carte : on montre le dos du vêtement (s'il y a une photo du dos) */
(function () {
  document.querySelectorAll("img[data-carte-img]").forEach(img => {
    const carte = img.closest("[data-carte]") || img.parentElement;
    let face = img.getAttribute("src");
    // quand une pastille change la couleur, on retient la nouvelle face et son dos
    carte.querySelectorAll(".vbc-pa").forEach(pa => pa.addEventListener("mouseenter", () => {
      face = pa.dataset.img || face;
      if (pa.dataset.dos) img.dataset.dos = pa.dataset.dos; else delete img.dataset.dos;
    }));
    if (img.dataset.dos) { const pre = new Image(); pre.src = img.dataset.dos; }
    img.addEventListener("mouseenter", () => { if (img.dataset.dos) { face = img.getAttribute("src"); img.src = img.dataset.dos; } });
    img.addEventListener("mouseleave", () => { if (img.dataset.dos) img.src = face; });
  });
})();

/* Sections de cartes (accueil, « Tu aimeras aussi ») :
   - moins de 4 cartes → pas de « Tout voir » (inutile)
   - flèches ‹ › seulement s'il y a vraiment des cartes cachées à faire défiler */
(function () {
  document.querySelectorAll(".product-slider").forEach(section => {
    const conteneur = section.querySelector(".productContainer");
    if (!conteneur) return;
    const nb = conteneur.querySelectorAll("[data-carte]").length;
    const lien = section.querySelector(".vb-sec-link");
    const separateur = section.querySelector(".vb-sec-sep");
    const fleches = section.querySelectorAll(".vb-sec-arrow");
    if (nb < 4) { if (lien) lien.hidden = true; if (separateur) separateur.hidden = true; }
    const maj = () => {
      const defile = conteneur.scrollWidth > conteneur.clientWidth + 4;
      fleches.forEach(f => { f.hidden = !defile; });
      if (separateur && lien && !lien.hidden) separateur.hidden = !defile;
    };
    maj();
    window.addEventListener("resize", maj);
    window.addEventListener("load", maj);
  });
})();
