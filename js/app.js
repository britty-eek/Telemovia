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