/* =========================================================
   TeleMovia - JavaScript
   This file makes the site work. It talks to the TVmaze API,
   shows the results on the page, runs the binge planner,
   draws the chart and saves My List.

   How the data flows:
   1. The user searches a title -> GET /search/shows?q=<title>
   2. The user picks a show     -> GET /shows/<id>?embed[]=episodes&embed[]=cast
                                   GET /shows/<id>/images (picture for the banner)
   3. I use that data to update the banner, the planner and the chart
   ========================================================= */

// The start of every TVmaze link, so I don't have to type it each time
const API_ROOT = "https://api.tvmaze.com";

// My backup pictures for when a show has no poster or an actor has no photo
const NO_POSTER = "assets/no-poster.svg";
const NO_PERSON = "assets/no-photo.svg";

// The name My List is saved under in the browser
const WATCHLIST_KEY = "telemovia-watchlist";

/* ---------- App state ----------
   One object that remembers everything about what the user is doing right now,
   like which show they picked and which season they're looking at. */
const state = {
  selectedId: null,        // the ID of the show the user picked
  show: null,              // all the show info TVmaze sent back
  backdrop: null,          // the picture I'm using for the banner
  episodes: [],            // the show's episodes
  cast: [],                // the show's cast
  season: "all",           // which season is picked in the dropdown
  hoursPerDay: 2,          // how many hours a day the user can watch
  heroIndex: 0,            // which show the banner is showing (for the dots)
  lastSearch: "",          // the last thing searched, so the Retry button can search it again
  searchController: null,  // lets me cancel an old search if the user starts a new one
  detailsController: null  // lets me cancel loading a show if the user picks a different one
};

/* ---------- Grabbing elements from the page ----------
   I save these at the start so I don't have to find them again every time I need them. */
const siteHeader = document.getElementById("siteHeader");
const searchToggle = document.getElementById("searchToggle");
const searchPanel = document.getElementById("searchPanel");
const plannerNavLink = document.getElementById("plannerNavLink");

const heroBg = document.getElementById("heroBg");
const heroStatus = document.getElementById("heroStatus");
const heroWelcome = document.getElementById("heroWelcome");
const heroShow = document.getElementById("heroShow");
const heroTitle = document.getElementById("heroTitle");
const heroDots = document.getElementById("heroDots");
const heroPlan = document.getElementById("heroPlan");
const heroAdd = document.getElementById("heroAdd");

const searchStatus = document.getElementById("searchStatus");
const resultsRow = document.getElementById("resultsRow");
const resultsSummary = document.getElementById("resultsSummary");

const detailsSection = document.getElementById("details-section");
const seasonSelect = document.getElementById("seasonSelect");
const hoursInput = document.getElementById("hoursInput");

const canvas = document.getElementById("seasonChart");
const chartText = document.getElementById("chartText");
const chartCaption = document.getElementById("chartCaption");

/* =========================================================
   HELPER FUNCTIONS
   Small functions I use over and over in the rest of the file
   ========================================================= */

// Gets data from TVmaze and turns it into JSON.
// fetch() only fails by itself if there's no internet. If TVmaze sends back
// an error like 404 or 500, fetch still counts it as "worked". So I check
// response.ok myself and throw an error if something went wrong.
async function fetchJSON(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`TVmaze answered with HTTP ${response.status}.`);
  }
  return response.json();
}

// TVmaze sends show descriptions with HTML tags in them, like "<p><b>Friends</b> is...</p>".
// This removes the tags and keeps only the words. I do this instead of using innerHTML,
// so no code from the API can ever run on my page.
function toPlainText(html) {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style").forEach(node => node.remove());
  return doc.body.textContent.trim();
}

// Takes a date like "1994-09-22" and gives back just the year, "1994"
function yearOf(dateString) {
  return dateString ? dateString.slice(0, 4) : "Year unknown";
}

// Cuts long descriptions short for the banner. It cuts at a space
// so a word doesn't get chopped in half, then adds "..."
function shorten(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, text.lastIndexOf(" ", max)) + "...";
}

// Turns minutes into something easier to read, like 750 -> "12 h 30 min"
function formatMinutes(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = Math.round(totalMinutes % 60);
  if (hours === 0) return `${minutes} min`;
  return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
}

// Shows a message to the user in one of my status boxes.
// type can be "loading" (adds the blinking dots), "info" or "error".
// If I give it an onRetry function, it adds a Retry button too.
// Sending an empty message clears the box.
function setStatus(box, type, message, onRetry) {
  box.replaceChildren();
  box.classList.toggle("is-error", type === "error");
  if (!message) return;

  if (type === "loading") {
    const loader = document.createElement("span");
    loader.className = "loader";
    loader.setAttribute("aria-hidden", "true");
    loader.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
    box.append(loader);
  }

  const text = document.createElement("span");
  text.textContent = message;
  box.append(text);

  if (onRetry) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn-gold btn-sm";
    retry.textContent = "Retry";
    retry.addEventListener("click", onRetry);
    box.append(retry);
  }
}

// Makes an <img>. If the show has no picture, or the picture link is broken,
// it swaps in my backup picture so the user never sees a broken image icon.
function makeImage(src, alt, fallback = NO_POSTER) {
  const img = document.createElement("img");
  img.src = src || fallback;
  img.alt = alt;
  img.loading = "lazy";  // only loads the picture when it's about to come on screen
  img.addEventListener("error", () => { img.src = fallback; }, { once: true });
  return img;
}

// Builds one poster card for the search results and My List rows.
// I made each card a <button> so people can also pick a show with the keyboard
// (Tab to it, then Enter), not only with a mouse.
function makePosterCard(show) {
  const li = document.createElement("li");

  const card = document.createElement("button");
  card.type = "button";
  card.className = "poster-card";
  card.dataset.id = show.id;  // saves the show ID on the card so I know which one was clicked
  if (show.id === state.selectedId) card.classList.add("is-selected");

  // The poster picture
  const frame = document.createElement("div");
  frame.className = "poster-frame";
  frame.append(makeImage(show.image && show.image.medium, ""));

  // The gold rating badge. Only added if TVmaze actually has a rating.
  if (show.rating && typeof show.rating.average === "number") {
    const badge = document.createElement("span");
    badge.className = "rating-badge";
    badge.textContent = `★ ${show.rating.average}`;
    frame.append(badge);
  }

  const title = document.createElement("p");
  title.className = "poster-title";
  title.textContent = show.name;

  // Year, language and genres. These help the user tell apart shows with
  // the same name, like "Girls" (2012, English) and "Girls" (Mongolian).
  const meta = document.createElement("p");
  meta.className = "poster-meta";
  const genres = show.genres && show.genres.length ? show.genres.slice(0, 2).join(", ") : "Genre not listed";
  meta.textContent = `${yearOf(show.premiered)} · ${show.language || "Language not listed"} · ${genres}`;

  card.append(frame, title, meta);

  // What a screen reader says when the user lands on this card
  card.setAttribute("aria-label", `${show.name}, ${meta.textContent}. Select to plan this show.`);

  // Clicking the card loads that show (the second API request)
  card.addEventListener("click", () => selectShow(show.id));

  li.append(card);
  return li;
}

/* =========================================================
   API REQUEST 1: SEARCHING FOR A SHOW
   ========================================================= */
async function searchShows(query) {
  query = query.trim();  // removes extra spaces at the start and end
  document.getElementById("results-section").scrollIntoView();

  // If the search box is empty, I don't send a request. I just tell the user.
  if (!query) {
    setStatus(searchStatus, "info", "Type a show title first, for example “Friends”.");
    return;
  }

  state.lastSearch = query;

  // If an older search is still loading, cancel it,
  // so old results can't show up after the new ones
  if (state.searchController) state.searchController.abort();
  state.searchController = new AbortController();

  // Builds the link, e.g. https://api.tvmaze.com/search/shows?q=friends
  // URLSearchParams handles spaces and symbols in the search for me
  const url = new URL(`${API_ROOT}/search/shows`);
  url.search = new URLSearchParams({ q: query }).toString();

  // Loading state: disable the Search buttons, clear the old results,
  // and show the blinking loading dots
  const buttons = document.querySelectorAll(".js-search-button");
  buttons.forEach(button => { button.disabled = true; });
  resultsRow.replaceChildren();
  resultsSummary.textContent = `Searching for “${query}”...`;
  setStatus(searchStatus, "loading", "Loading shows from TVmaze...");

  try {
    const results = await fetchJSON(url, state.searchController.signal);

    // No results: tell the user and give them a tip
    if (!Array.isArray(results) || results.length === 0) {
      resultsSummary.textContent = "0 shows found.";
      setStatus(searchStatus, "info", `No shows matched “${query}”. Check the spelling or try a shorter title.`);
      return;
    }

    // TVmaze sends back a list of { score, show }. I only need the show part.
    const shows = results.map(item => item.show);
    shows.forEach(show => resultsRow.append(makePosterCard(show)));
    resultsRow.scrollLeft = 0;  // starts the row back at the first poster
    resultsSummary.textContent = `${shows.length} show${shows.length === 1 ? "" : "s"} for “${query}”. Select one to plan it.`;
    setStatus(searchStatus, "info", "");  // clears the loading message
  } catch (error) {
    // AbortError means I cancelled this search on purpose, so there's nothing to show
    if (error.name === "AbortError") return;

    // Real error: show a friendly message and a Retry button that searches again.
    // A TypeError here means the request didn't go through at all (no internet).
    resultsSummary.textContent = "The search did not finish.";
    const message = error instanceof TypeError
      ? "Could not reach TVmaze. Check your internet connection."
      : error.message;
    setStatus(searchStatus, "error", message, () => searchShows(state.lastSearch));
  } finally {
    // This runs whether the search worked or not, so the buttons always come back
    buttons.forEach(button => { button.disabled = false; });
  }
}

/* =========================================================
   API REQUEST 2: LOADING THE SHOW THE USER PICKED
   (with its episodes, cast and pictures)
   ========================================================= */

// Picks the best picture for the banner. First it looks for a wide "background"
// picture from TVmaze. If there isn't one, it uses the poster instead
// (my CSS blurs it so it still looks good stretched out).
function pickBackdrop(images, show) {
  const list = Array.isArray(images) ? images : [];
  const wide = list.find(img => img.type === "background" && img.main)
    || list.find(img => img.type === "background")
    || list.find(img => img.type === "banner");
  if (wide && wide.resolutions && wide.resolutions.original) {
    return { url: wide.resolutions.original.url, isPoster: false };
  }
  const poster = show.image && (show.image.original || show.image.medium);
  return poster ? { url: poster, isPoster: true } : null;
}

async function selectShow(id) {
  state.selectedId = id;

  // Gives the picked poster a red border (and removes it from the others)
  document.querySelectorAll(".poster-card").forEach(card => {
    card.classList.toggle("is-selected", Number(card.dataset.id) === id);
  });

  // If another show is still loading, cancel it so its data
  // can't show up on top of the show the user just picked
  if (state.detailsController) state.detailsController.abort();
  state.detailsController = new AbortController();
  const signal = state.detailsController.signal;

  // Builds the link for the show. "embed[]" lets me get the episodes and cast
  // in the same request instead of making 2 extra calls.
  // e.g. https://api.tvmaze.com/shows/431?embed[]=episodes&embed[]=cast
  const showUrl = new URL(`${API_ROOT}/shows/${id}`);
  showUrl.search = new URLSearchParams([["embed[]", "episodes"], ["embed[]", "cast"]]).toString();
  const imagesUrl = `${API_ROOT}/shows/${id}/images`;

  // Go back up to the banner and show the loading message there
  window.scrollTo({ top: 0 });
  setStatus(heroStatus, "loading", "Loading seasons, episodes and cast...");

  try {
    // Promise.all sends both requests at the same time, which is faster than one after the other.
    // The pictures are just extra, so if that request fails I don't want the whole thing
    // to fail. I catch the error and use an empty list, then the poster gets used instead.
    const [show, images] = await Promise.all([
      fetchJSON(showUrl, signal),
      fetchJSON(imagesUrl, signal).catch(error => {
        if (error.name === "AbortError") throw error;
        return [];
      })
    ]);

    // Double check: only use this data if it's for the show the user still has picked
    if (show.id !== state.selectedId) return;

    // Save everything in my state object
    state.show = show;
    state.backdrop = pickBackdrop(images, show);
    state.episodes = (show._embedded && show._embedded.episodes) || [];
    state.cast = (show._embedded && show._embedded.cast) || [];
    state.season = "all";
    state.heroIndex = 0;

    setStatus(heroStatus, "info", "");  // clears the loading message

    // I show the planner section BEFORE drawing the chart. If it's still hidden,
    // the canvas has no size and the chart comes out blank.
    detailsSection.hidden = false;
    plannerNavLink.hidden = false;

    // Update every part of the page with the new show
    renderHero();
    buildSeasonOptions();
    updatePlanner();
    renderCast();

    // Moves keyboard focus to the show title, so keyboard and
    // screen reader users know the new show has loaded
    heroTitle.focus();
  } catch (error) {
    if (error.name === "AbortError") return;
    const message = error instanceof TypeError
      ? "Could not load this show. Check your connection."
      : error.message;
    setStatus(heroStatus, "error", message, () => selectShow(id));
  }
}

/* =========================================================
   THE BANNER (HERO) AND ITS DOTS
   The banner shows the show the user picked first, then any shows saved
   in My List. Each one gets a dot. Switching between them doesn't need
   a new API request, because I already saved their info in My List.
   ========================================================= */

// Takes the full show info from TVmaze and keeps only what the banner and My List need
function toSlide(show, backdrop) {
  return {
    id: show.id,
    name: show.name,
    premiered: show.premiered,
    language: show.language,
    genres: show.genres || [],
    rating: show.rating,
    image: show.image,
    url: show.url,
    summary: toPlainText(show.summary),
    backdrop: backdrop
  };
}

// Makes the list of shows for the banner: the picked show first,
// then the My List shows (skipping the picked one so it isn't there twice)
function getHeroSlides() {
  const slides = [];
  if (state.show) slides.push(toSlide(state.show, state.backdrop));
  watchlist.forEach(item => {
    if (item.id !== state.selectedId) slides.push(item);
  });
  return slides;
}

// Draws the banner for whichever show is on right now
function renderHero() {
  const slides = getHeroSlides();
  heroDots.replaceChildren();

  // If no show is picked and My List is empty, show the welcome
  // message and the big search bar instead
  if (slides.length === 0) {
    heroWelcome.hidden = false;
    heroShow.hidden = true;
    heroBg.classList.remove("has-image", "is-poster");
    return;
  }

  if (state.heroIndex >= slides.length) state.heroIndex = 0;
  const slide = slides[state.heroIndex];
  const isSelected = slide.id === state.selectedId;

  heroWelcome.hidden = true;
  heroShow.hidden = false;

  // Background picture. I pass the link to my CSS through the --hero-img variable.
  if (slide.backdrop) {
    heroBg.style.setProperty("--hero-img", `url("${slide.backdrop.url}")`);
    heroBg.classList.add("has-image");
    heroBg.classList.toggle("is-poster", slide.backdrop.isPoster);
  } else {
    heroBg.classList.remove("has-image", "is-poster");
  }

  // The small gold label changes depending on where the show came from
  document.getElementById("heroKicker").textContent = isSelected ? "Now planning" : "From My List";
  heroTitle.textContent = slide.name;

  // The line under the title: year · genres · rating · language
  const meta = document.getElementById("heroMeta");
  meta.replaceChildren();
  const parts = [yearOf(slide.premiered), slide.genres.length ? slide.genres.join(", ") : "Genre not listed"];
  if (slide.rating && typeof slide.rating.average === "number") parts.push(`★ ${slide.rating.average}`);
  parts.push(slide.language || "Language not listed");
  parts.forEach(text => {
    const span = document.createElement("span");
    span.textContent = text;
    if (text.startsWith("★")) span.className = "rating";  // makes the rating gold
    meta.append(span);
  });

  // The description, cut short so it doesn't take over the banner
  document.getElementById("heroSummary").textContent =
    shorten(slide.summary || "TVmaze does not have a description for this show yet.", 260);

  // The main button says "View plan" if this show is already loaded, or "Plan binge" if not
  document.getElementById("heroPlanText").textContent = isSelected ? "View plan" : "Plan binge";
  heroPlan.dataset.id = slide.id;

  // The + button turns gold if this show is already saved, and its label
  // changes so screen readers know whether it will add or remove
  const saved = isSaved(slide.id);
  heroAdd.setAttribute("aria-pressed", String(saved));
  heroAdd.setAttribute("aria-label", saved ? `Remove ${slide.name} from My List` : `Add ${slide.name} to My List`);

  // The info button opens the show's page on TVmaze
  document.getElementById("heroInfo").href = slide.url || "https://www.tvmaze.com";

  // One dot per show, but only if there's more than one show to switch between
  if (slides.length > 1) {
    slides.forEach((s, index) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "dot";
      dot.setAttribute("aria-label", `Feature ${s.name}`);
      if (index === state.heroIndex) dot.setAttribute("aria-current", "true");
      dot.addEventListener("click", () => {
        state.heroIndex = index;
        renderHero();
      });
      heroDots.append(dot);
    });
  }
}

// "Plan binge" / "View plan" button: if the show is already loaded, scroll down
// to the planner. If it's a My List show, load it first (API request 2).
heroPlan.addEventListener("click", () => {
  const id = Number(heroPlan.dataset.id);
  if (id === state.selectedId) {
    detailsSection.scrollIntoView();
  } else {
    selectShow(id);
  }
});

// The + button adds the show on the banner to My List, or removes it if it's already there
heroAdd.addEventListener("click", () => {
  const slide = getHeroSlides()[state.heroIndex];
  if (slide) toggleWatchlist(slide);
});


/* =========================================================
   MY FEATURE: THE BINGE PLANNER
   Works out how long the show takes to watch and when the user will finish
   ========================================================= */

// Gets how long one episode is. Some episodes on TVmaze have no runtime,
// so I use the show's average runtime instead and mark it as an estimate.
function episodeMinutes(episode) {
  if (typeof episode.runtime === "number") return { minutes: episode.runtime, estimated: false };
  const fallback = state.show.averageRuntime || state.show.runtime;
  if (typeof fallback === "number") return { minutes: fallback, estimated: true };
  return { minutes: 0, estimated: true };
}

// Groups the episodes by season and adds up each season's episodes and minutes.
// The result looks like: [{ season: 1, count: 10, minutes: 470 }, { season: 2, ... }]
function getSeasonTotals() {
  const totals = {};
  state.episodes.forEach(episode => {
    const key = episode.season;
    if (!totals[key]) totals[key] = { season: key, count: 0, minutes: 0 };
    totals[key].count += 1;
    totals[key].minutes += episodeMinutes(episode).minutes;
  });
  return Object.values(totals).sort((a, b) => a.season - b.season);
}

// Fills the Season dropdown with "All seasons" plus one option for each season
function buildSeasonOptions() {
  seasonSelect.replaceChildren();
  seasonSelect.append(new Option(`All seasons (${state.episodes.length} episodes)`, "all"));
  getSeasonTotals().forEach(s => {
    seasonSelect.append(new Option(`Season ${s.season} (${s.count} episodes)`, String(s.season)));
  });
  seasonSelect.value = "all";
  seasonSelect.disabled = state.episodes.length === 0;  // nothing to pick if there are no episodes
}

// Gives back only the episodes for the season picked in the dropdown
function getFilteredEpisodes() {
  if (state.season === "all") return state.episodes;
  return state.episodes.filter(ep => String(ep.season) === state.season);
}

// The main planner function. It runs every time the show, the season
// or the hours change. It adds up the runtime, works out the days and
// finish date, then updates the episode list and the chart.
function updatePlanner() {
  const episodes = getFilteredEpisodes();
  let totalMinutes = 0;
  let estimatedCount = 0;

  // Add up the minutes and count how many episodes were estimated
  episodes.forEach(ep => {
    const { minutes, estimated } = episodeMinutes(ep);
    totalMinutes += minutes;
    if (estimated) estimatedCount += 1;
  });

  const hours = state.hoursPerDay;
  document.getElementById("statEpisodes").textContent = episodes.length;
  document.getElementById("statRuntime").textContent = episodes.length ? formatMinutes(totalMinutes) : "-";

  if (episodes.length && totalMinutes > 0 && hours > 0) {
    // Days = total minutes ÷ minutes per day, rounded UP
    // (if there's even 1 episode left over, that's still another day)
    const days = Math.ceil(totalMinutes / (hours * 60));

    // Finish date = today + the number of days. I take away 1 because today counts as day 1.
    const finish = new Date();
    finish.setDate(finish.getDate() + days - 1);
    document.getElementById("statDays").textContent = days;
    document.getElementById("statFinish").textContent =
      finish.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  } else {
    document.getElementById("statDays").textContent = "-";
    document.getElementById("statFinish").textContent = "-";
  }

  // The small note under the boxes, so the user knows when a number is an estimate
  const note = document.getElementById("runtimeNote");
  if (episodes.length === 0) {
    note.textContent = "TVmaze has no episode list for this show yet, so a plan can't be calculated.";
  } else if (estimatedCount > 0) {
    note.textContent = `${estimatedCount} episode${estimatedCount === 1 ? " has" : "s have"} no runtime listed, so the show's average runtime was used.`;
  } else {
    note.textContent = "";
  }

  renderEpisodes(episodes);
  drawSeasonChart();
}

/* ---------- Episode list ---------- */
function renderEpisodes(episodes) {
  const list = document.getElementById("episodeList");
  list.replaceChildren();  // clears the old list first

  if (episodes.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "No episodes listed.";
    list.append(li);
    return;
  }

  episodes.forEach(ep => {
    const li = document.createElement("li");
    li.className = "episode";

    // The episode code, like S01E05. padStart adds the 0 in front of single numbers.
    // Specials don't have an episode number on TVmaze, so I label them "Special".
    const code = document.createElement("span");
    code.className = "episode-code";
    code.textContent = typeof ep.number === "number"
      ? `S${String(ep.season).padStart(2, "0")}E${String(ep.number).padStart(2, "0")}`
      : `S${String(ep.season).padStart(2, "0")} Special`;

    const name = document.createElement("span");
    name.className = "episode-name";
    name.textContent = ep.name || "Untitled episode";

    // Air date and runtime, with a fallback for anything TVmaze doesn't have
    const info = document.createElement("span");
    info.className = "episode-info";
    const runtime = typeof ep.runtime === "number" ? `${ep.runtime} min` : "Runtime n/a";
    info.textContent = `${ep.airdate || "Air date n/a"} · ${runtime}`;

    li.append(code, name, info);

    // Only adds the episode description if there is one
    const summary = toPlainText(ep.summary);
    if (summary) {
      const p = document.createElement("p");
      p.className = "episode-summary";
      p.textContent = summary;
      li.append(p);
    }
    list.append(li);
  });
}

/* ---------- Cast row ---------- */
function renderCast() {
  const row = document.getElementById("castRow");
  row.replaceChildren();

  if (state.cast.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "TVmaze has no cast list for this show.";
    row.append(li);
    return;
  }

  // Shows up to 20 cast members
  state.cast.slice(0, 20).forEach(member => {
    const person = member.person || {};
    const character = member.character || {};
    const li = document.createElement("li");

    // Uses the actor's photo first. If there isn't one, it tries the character's
    // photo, and if there's neither, my backup silhouette picture.
    const photo = (person.image && person.image.medium) || (character.image && character.image.medium);
    const img = makeImage(photo, "", NO_PERSON);

    const name = document.createElement("p");
    name.className = "cast-name";
    name.textContent = person.name || "Name not listed";

    const role = document.createElement("p");
    role.className = "cast-role";
    role.textContent = character.name ? `as ${character.name}` : "Role not listed";

    li.append(img, name, role);
    row.append(li);
  });
  row.scrollLeft = 0;
}

/* =========================================================
   THE CANVAS CHART: HOURS OF VIEWING PER SEASON
   It redraws when a show loads, when the season or hours change,
   and when the window is resized.
   ========================================================= */
function drawSeasonChart() {
  const seasons = getSeasonTotals();
  const ctx = canvas.getContext("2d");

  // Makes the canvas the same size as it shows on screen. Phones and HD screens
  // have more pixels (devicePixelRatio), so I multiply by that to stop it looking blurry.
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);  // wipes the old chart

  // I also write the numbers out as text under the chart. Screen readers can't
  // read a canvas picture, so this way everyone can get the information.
  chartText.replaceChildren();
  const showName = state.show ? state.show.name : "this show";
  chartCaption.textContent = `Hours of viewing per season for ${showName}`;

  // If there are no episodes, write a message on the chart instead
  if (seasons.length === 0) {
    ctx.fillStyle = "#4a0a12";
    ctx.font = "16px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("No episode data to chart", width / 2, height / 2);
    const li = document.createElement("li");
    li.textContent = "No episode data to chart.";
    chartText.append(li);
    return;
  }

  // Space around the chart for the labels
  const pad = { top: 28, right: 12, bottom: 32, left: 44 };
  const chartW = width - pad.left - pad.right;
  const chartH = height - pad.top - pad.bottom;

  // The longest season decides how tall the chart goes
  const maxHours = Math.max(...seasons.map(s => s.minutes / 60), 1);
  const slot = chartW / seasons.length;     // space for each bar
  const barW = Math.min(56, slot * 0.7);    // bar width, but never wider than 56px

  // Draws 5 faint lines across the chart with the hour labels on the left (0h, 5h, 10h...)
  ctx.strokeStyle = "#e8d3c7";
  ctx.fillStyle = "#6b3a3a";
  ctx.font = "12px Inter, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= 4; i++) {
    const value = (maxHours / 4) * i;
    const y = pad.top + chartH - (value / maxHours) * chartH;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillText(`${value.toFixed(value < 10 ? 1 : 0)}h`, pad.left - 6, y);
  }

  // One bar for each season. The taller the bar, the more hours that season takes.
  seasons.forEach((s, index) => {
    const hours = s.minutes / 60;
    const barH = (hours / maxHours) * chartH;
    const x = pad.left + slot * index + (slot - barW) / 2;
    const y = pad.top + chartH - barH;  // canvas counts y from the top, so I flip it
    const isChosen = state.season === String(s.season);
    const isActive = state.season === "all" || isChosen;

    // Colours: the season picked in the dropdown is gold, the rest are red.
    // If one season is picked, the others fade to light pink.
    ctx.fillStyle = isChosen ? "#ffc93c" : isActive ? "#d62828" : "#e7b3b3";
    ctx.fillRect(x, y, barW, barH);

    // Episode count on top of each bar (skipped for very long shows so it doesn't get crowded)
    ctx.fillStyle = "#2a0c0e";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    if (seasons.length <= 15) ctx.fillText(`${s.count} ep`, x + barW / 2, y - 4);

    // Season label under each bar (S1, S2...). For shows with lots of seasons
    // I skip some labels so they don't overlap.
    ctx.textBaseline = "top";
    const step = Math.ceil(seasons.length / 20);
    if (index % step === 0) ctx.fillText(`S${s.season}`, x + barW / 2, pad.top + chartH + 8);

    // The text version of this bar, for under the chart
    const li = document.createElement("li");
    li.textContent = `Season ${s.season}: ${s.count} episodes, ${formatMinutes(s.minutes)}`;
    chartText.append(li);
  });
}

/* =========================================================
   MY LIST (saved in the browser with localStorage)
   ========================================================= */

// Loads My List from the browser. The try/catch is there in case the
// browser blocks storage or the saved data got messed up, so the site doesn't crash.
function loadWatchlist() {
  try {
    return JSON.parse(localStorage.getItem(WATCHLIST_KEY)) || [];
  } catch {
    return [];
  }
}

// Saves My List to the browser. localStorage can only store text,
// so I turn the list into a JSON string first.
function saveWatchlist(list) {
  try {
    localStorage.setItem(WATCHLIST_KEY, JSON.stringify(list));
  } catch {
    // If saving doesn't work, My List still works until the page is closed
  }
}

let watchlist = loadWatchlist();

// Checks if a show is already in My List
function isSaved(id) {
  return watchlist.some(item => item.id === id);
}

// Adds the show to My List, or removes it if it's already there.
// Then it saves and updates the My List row and the banner.
function toggleWatchlist(slide) {
  if (isSaved(slide.id)) {
    watchlist = watchlist.filter(item => item.id !== slide.id);
  } else {
    watchlist.push(slide);
  }
  saveWatchlist(watchlist);
  renderWatchlist();
  renderHero();
}

// Draws the My List row and updates the number bubble in the menu
function renderWatchlist() {
  const row = document.getElementById("watchlistRow");
  row.replaceChildren();
  document.getElementById("watchlistEmpty").hidden = watchlist.length > 0;
  document.getElementById("watchlistCount").textContent = watchlist.length;
  watchlist.forEach(show => row.append(makePosterCard(show)));
}

/* =========================================================
   EVENT LISTENERS (what happens when the user clicks or types)
   ========================================================= */

// I have 2 search bars (the big one on the banner and the one in the menu).
// Both of them use the same searchShows function.
document.querySelectorAll(".js-search-form").forEach(form => {
  form.addEventListener("submit", event => {
    event.preventDefault();  // stops the page from reloading when the form is sent
    const input = form.querySelector("input");
    searchShows(input.value);
    closeSearchPanel();
  });
});

// Clicking a "Browse fan favourites" tile puts the show name
// in the search box and searches for it straight away
document.querySelectorAll(".tile").forEach(tile => {
  tile.addEventListener("click", () => {
    document.getElementById("navSearchInput").value = tile.dataset.query;
    searchShows(tile.dataset.query);
  });
});

// Opening and closing the search box in the menu
function closeSearchPanel() {
  searchPanel.hidden = true;
  searchToggle.setAttribute("aria-expanded", "false");
  searchToggle.setAttribute("aria-label", "Open search");
}
searchToggle.addEventListener("click", () => {
  const opening = searchPanel.hidden;
  searchPanel.hidden = !opening;
  searchToggle.setAttribute("aria-expanded", String(opening));
  searchToggle.setAttribute("aria-label", opening ? "Close search" : "Open search");
  // Puts the cursor in the search box right away so the user can just start typing
  if (opening) document.getElementById("navSearchInput").focus();
});

// Pressing Escape closes the search box
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !searchPanel.hidden) {
    closeSearchPanel();
    searchToggle.focus();
  }
});

// Gives the white highlight to the menu link that was clicked
document.querySelectorAll(".nav-item").forEach(link => {
  link.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach(item => {
      item.classList.remove("is-active");
      item.removeAttribute("aria-current");
    });
    link.classList.add("is-active");
    link.setAttribute("aria-current", "true");
  });
});

// The < and > arrows scroll their row by most of the screen width.
// data-scroll in the HTML says which row, and data-dir says which way (-1 left, 1 right).
document.querySelectorAll("[data-scroll]").forEach(button => {
  button.addEventListener("click", () => {
    const row = document.getElementById(button.dataset.scroll);
    row.scrollBy({ left: Number(button.dataset.dir) * row.clientWidth * 0.8 });
  });
});

// When the user picks a different season, redo the planner and chart
seasonSelect.addEventListener("change", () => {
  state.season = seasonSelect.value;
  updatePlanner();
});

// When the user changes the hours, check it's between 0.5 and 16 first.
// If it isn't, the box turns red and the plan stays the same until they fix it.
hoursInput.addEventListener("input", () => {
  const value = Number(hoursInput.value);
  const valid = value >= 0.5 && value <= 16;
  hoursInput.classList.toggle("is-invalid", !valid);
  if (!valid) return;
  state.hoursPerDay = value;
  updatePlanner();
});

// Stops the page from reloading if someone presses Enter in the planner
document.getElementById("plannerForm").addEventListener("submit", event => event.preventDefault());

// When the user scrolls down, the header gets a dark background
// and the back-to-top button shows up
const toTop = document.getElementById("toTop");
window.addEventListener("scroll", () => {
  siteHeader.classList.toggle("scrolled", window.scrollY > 40);
  toTop.hidden = window.scrollY < 600;
});

// Redraws the chart when the window changes size. The timer waits until the user
// stops resizing, so it doesn't redraw hundreds of times while they drag.
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state.show) drawSeasonChart(); }, 150);
});

/* ---------- When the page first opens ----------
   Show My List (if anything was saved before) and set up the banner */
renderWatchlist();
renderHero();