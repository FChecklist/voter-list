// One mobile-number field for every product (new-work plan step 11; owner, 30 Dec 2026).
// What the person sees: a country code list, then the number box. The list starts on the country the visitor's
// internet address belongs to (asked from Cloudflare's own /cdn-cgi/trace on this site; nothing is stored or sent
// anywhere else) and on India when that is not known. The person can change it. A number that starts with + is
// used exactly as typed, so numbers already saved keep working. The country list is the one Housie's join page uses.
(function (W) {
  "use strict";
  var D = W.document;
  if (!D || W.PhoneField) return;
  var LIST = "TK|Tokelau|690;NU|Niue|683;WF|Wallis and Futuna|681;SH|Saint Helena|290;AC|Ascension Island|247;IO|British Indian Ocean Territory|246;AF|Afghanistan|93;AL|Albania|355;DZ|Algeria|213;AS|American Samoa|1;AD|Andorra|376;AO|Angola|244;AI|Anguilla|1;AG|Antigua and Barbuda|1;AR|Argentina|54;AM|Armenia|374;AW|Aruba|297;AU|Australia|61;AT|Austria|43;AZ|Azerbaijan|994;BS|Bahamas|1;BH|Bahrain|973;BD|Bangladesh|880;BB|Barbados|1;BY|Belarus|375;BE|Belgium|32;BZ|Belize|501;BJ|Benin|229;BM|Bermuda|1;BT|Bhutan|975;BO|Bolivia|591;BA|Bosnia and Herzegovina|387;BW|Botswana|267;BR|Brazil|55;VG|British Virgin Islands|1;BN|Brunei|673;BG|Bulgaria|359;BF|Burkina Faso|226;BI|Burundi|257;KH|Cambodia|855;CM|Cameroon|237;CA|Canada|1;CV|Cape Verde|238;KY|Cayman Islands|1;CF|Central African Republic|236;TD|Chad|235;CL|Chile|56;CN|China|86;CO|Colombia|57;KM|Comoros|269;CG|Congo|242;CD|Congo (Democratic Republic)|243;CK|Cook Islands|682;CR|Costa Rica|506;CI|Cote d'Ivoire|225;HR|Croatia|385;CU|Cuba|53;CW|Curacao|599;CY|Cyprus|357;CZ|Czechia|420;DK|Denmark|45;DJ|Djibouti|253;DM|Dominica|1;DO|Dominican Republic|1;EC|Ecuador|593;EG|Egypt|20;SV|El Salvador|503;GQ|Equatorial Guinea|240;ER|Eritrea|291;EE|Estonia|372;SZ|Eswatini|268;ET|Ethiopia|251;FK|Falkland Islands|500;FO|Faroe Islands|298;FJ|Fiji|679;FI|Finland|358;FR|France|33;GF|French Guiana|594;PF|French Polynesia|689;GA|Gabon|241;GM|Gambia|220;GE|Georgia|995;DE|Germany|49;GH|Ghana|233;GI|Gibraltar|350;GR|Greece|30;GL|Greenland|299;GD|Grenada|1;GP|Guadeloupe|590;GU|Guam|1;GT|Guatemala|502;GG|Guernsey|44;GN|Guinea|224;GW|Guinea-Bissau|245;GY|Guyana|592;HT|Haiti|509;HN|Honduras|504;HK|Hong Kong|852;HU|Hungary|36;IS|Iceland|354;IN|India|91;ID|Indonesia|62;IR|Iran|98;IQ|Iraq|964;IE|Ireland|353;IM|Isle of Man|44;IL|Israel|972;IT|Italy|39;JM|Jamaica|1;JP|Japan|81;JE|Jersey|44;JO|Jordan|962;KZ|Kazakhstan|7;KE|Kenya|254;KI|Kiribati|686;XK|Kosovo|383;KW|Kuwait|965;KG|Kyrgyzstan|996;LA|Laos|856;LV|Latvia|371;LB|Lebanon|961;LS|Lesotho|266;LR|Liberia|231;LY|Libya|218;LI|Liechtenstein|423;LT|Lithuania|370;LU|Luxembourg|352;MO|Macau|853;MG|Madagascar|261;MW|Malawi|265;M\u0059|Malaysia|60;MV|Maldives|960;ML|Mali|223;MT|Malta|356;MH|Marshall Islands|692;MQ|Martinique|596;MR|Mauritania|222;MU|Mauritius|230;YT|Mayotte|262;MX|Mexico|52;FM|Micronesia|691;MD|Moldova|373;MC|Monaco|377;MN|Mongolia|976;ME|Montenegro|382;MS|Montserrat|1;MA|Morocco|212;MZ|Mozambique|258;MM|Myanmar|95;NA|Namibia|264;NR|Nauru|674;NP|Nepal|977;NL|Netherlands|31;NC|New Caledonia|687;NZ|New Zealand|64;NI|Nicaragua|505;NE|Niger|227;NG|Nigeria|234;KP|North Korea|850;MK|North Macedonia|389;MP|Northern Mariana Islands|1;NO|Norway|47;OM|Oman|968;PK|Pakistan|92;PW|Palau|680;PS|Palestine|970;PA|Panama|507;PG|Papua New Guinea|675;PY|Paraguay|595;PE|Peru|51;PH|Philippines|63;PL|Poland|48;PT|Portugal|351;PR|Puerto Rico|1;QA|Qatar|974;RE|Reunion|262;RO|Romania|40;RU|Russia|7;RW|Rwanda|250;KN|Saint Kitts and Nevis|1;LC|Saint Lucia|1;VC|Saint Vincent and the Grenadines|1;WS|Samoa|685;SM|San Marino|378;ST|Sao Tome and Principe|239;SA|Saudi Arabia|966;SN|Senegal|221;RS|Serbia|381;SC|Seychelles|248;SL|Sierra Leone|232;SG|Singapore|65;SX|Sint Maarten|1;SK|Slovakia|421;SI|Slovenia|386;SB|Solomon Islands|677;SO|Somalia|252;ZA|South Africa|27;KR|South Korea|82;SS|South Sudan|211;ES|Spain|34;LK|Sri Lanka|94;SD|Sudan|249;SR|Suriname|597;SE|Sweden|46;CH|Switzerland|41;SY|Syria|963;TW|Taiwan|886;TJ|Tajikistan|992;TZ|Tanzania|255;TH|Thailand|66;TL|Timor-Leste|670;TG|Togo|228;TO|Tonga|676;TT|Trinidad and Tobago|1;TN|Tunisia|216;TR|Turkey|90;TM|Turkmenistan|993;TC|Turks and Caicos Islands|1;TV|Tuvalu|688;UG|Uganda|256;UA|Ukraine|380;AE|United Arab Emirates|971;GB|United Kingdom|44;US|United States|1;UY|Uruguay|598;VI|US Virgin Islands|1;UZ|Uzbekistan|998;VU|Vanuatu|678;VA|Vatican City|39;VE|Venezuela|58;VN|Vietnam|84;YE|Yemen|967;ZM|Zambia|260;ZW|Zimbabwe|263".split(";").map(function (r) { var p = r.split("|"); return { iso: p[0], name: p[1], dial: p[2] }; });
  var IDS = ["mb", "e3", "f_mobile", "ph"]; // the mobile number boxes of this product (boxes that also take a ticket or card number are left out)
  var chosen = "", guessed = "", asked = false, typedHere = {}, keptBare = {};
  // how long a national number is at least, where it matters for telling a typed country code from the number itself (others: 7)
  var LONG = { 1: 10, 91: 10, 55: 10, 52: 10, 49: 10, 7: 10, 44: 10, 86: 11, 39: 9 };
  var find = function (iso) { for (var i = 0; i < LIST.length; i++) if (LIST[i].iso === iso) return LIST[i]; return null; };
  var current = function () { return chosen || guessed || "IN"; };
  // a saved "+<code> <number>" is shown back as the right country and the bare number
  function split(value) {
    var t = String(value || "").trim(), m = /^\+(\d{1,3})[ -](.*)$/.exec(t);
    for (var n = 3; !m && n > 0; n--) { // saved without a space: the longest known code wins
      var code = t.slice(1, 1 + n);
      if (t.charAt(0) === "+" && /^\d+$/.test(code) && LIST.some(function (c) { return c.dial === code; })) m = [t, code, t.slice(1 + n)];
    }
    if (!m) return null;
    var now = find(current()), hit = now && now.dial === m[1] ? now : null;
    var main = { 1: "US", 7: "RU", 44: "GB", 39: "IT", 262: "RE" }[m[1]];
    if (!hit && main) hit = find(main);
    for (var i = 0; !hit && i < LIST.length; i++) if (LIST[i].dial === m[1]) hit = LIST[i];
    return hit && m[2] ? { iso: hit.iso, number: m[2] } : null;
  }
  // what the server gets: "+<code> <number>". The leading 0 used inside a country is dropped (Italy keeps it).
  function value(input) {
    var typed = String((input && input.value) || "").trim();
    var sel = input && input.previousElementSibling;
    var kept = input && input.phoneSaved;
    if (kept && typed === kept.shown) return kept.orig; // a number already saved, left as it was, is sent as it was
    if (!typed || /^(\+|00)/.test(typed) || !sel || !sel.hasAttribute("data-phonecc")) return typed;
    if (!sel.value) return typed; // a number saved without a code keeps none unless the person picks a country
    var c = find(sel.value) || find("IN"), n = /^(39|225|242|378)$/.test(c.dial) ? typed : typed.replace(/^0/, ""), d = typed.replace(/\D/g, ""); // in a few countries the leading 0 is part of the number
    if (d.indexOf(c.dial) === 0 && d.length >= 10 && d.length - c.dial.length >= (LONG[c.dial] || 7)) return "+" + d; // typed with the code but without the +
    var min = /^(1|91)$/.test(c.dial) ? 10 : /^(246|247|290|672|681|683|690)$/.test(c.dial) ? 4 : 7;
    if (n.replace(/\D/g, "").length < min) return typed; // too short to be a number: left bare, so the page's own check still refuses it
    return "+" + c.dial + " " + n;
  }
  function mount(input) {
    if (String(input.tagName).toUpperCase() !== "INPUT") return;
    var prev = input.previousElementSibling;
    if (prev && prev.hasAttribute("data-phonecc")) return;
    if (input.id === "ph" && D.getElementById("cc")) return; // this page has its own country list
    var orig = String(input.value || "").trim(), saved = split(orig);
    if (saved) { chosen = saved.iso; input.value = saved.number; input.phoneSaved = { shown: saved.number, orig: orig }; }
    // a number that was already there, without a code, stays without one (also after it is edited): the list says so
    var bare = !saved && !!orig && !/^(\+|00)/.test(orig) && (!!keptBare[orig] || !typedHere[orig]);
    var sel = D.createElement("select");
    sel.setAttribute("data-phonecc", "");
    if (input.id) sel.id = input.id + "-cc"; // so a page that redraws itself can see the person is using the list
    sel.setAttribute("aria-label", "Country code of the mobile number");
    sel.className = input.className;
    sel.style.cssText = "width:38%;margin-right:2%;min-height:48px;display:inline-block;vertical-align:top";
    LIST.slice().sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; }).forEach(function (c) {
      var o = D.createElement("option"); o.value = c.iso; o.textContent = c.name + " +" + c.dial; sel.appendChild(o);
    });
    if (bare) {
      var none = D.createElement("option"); none.value = ""; none.textContent = "No code (as saved)"; sel.insertBefore(none, sel.firstChild);
      sel.setAttribute("data-bare", "1");
    }
    sel.value = bare ? "" : current();
    input.addEventListener("input", function () { (sel.value ? typedHere : keptBare)[String(input.value).trim()] = 1; });
    sel.addEventListener("change", function () {
      var v = String(input.value).trim();
      if (sel.value) { chosen = sel.value; typedHere[v] = 1; delete keptBare[v]; } else keptBare[v] = 1;
      input.phoneSaved = null;
      if (input.dispatchEvent && W.Event) input.dispatchEvent(new W.Event("input", { bubbles: true })); // the page notes the new choice, as it does for typing
    });
    input.style.width = "60%"; input.style.display = "inline-block";
    input.parentNode.insertBefore(sel, input);
    ask();
  }
  function ask() {
    if (asked || !W.fetch) return;
    asked = true;
    try {
      W.fetch("/cdn-cgi/trace").then(function (r) { return r.ok ? r.text() : ""; }).then(function (t) {
        var m = /(?:^|\n)loc=([A-Z]{2})/.exec(t || "");
        if (!m || !find(m[1])) return;
        guessed = m[1];
        if (!chosen) Array.prototype.forEach.call(D.querySelectorAll("select[data-phonecc]:not([data-bare])"), function (s) { s.value = guessed; });
      }).catch(function () {});
    } catch (e) {}
  }
  function scan() { IDS.forEach(function (id) { var el = D.getElementById(id); if (el) mount(el); }); }
  W.PhoneField = { value: value, scan: scan };
  // pages repaint themselves, so look again whenever the page changes
  if (W.MutationObserver) new W.MutationObserver(scan).observe(D.documentElement, { childList: true, subtree: true });
  if (D.readyState === "loading") D.addEventListener("DOMContentLoaded", scan); else scan();
})(window);
