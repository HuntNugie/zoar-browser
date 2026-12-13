/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

add_task(function test_zoar_registration() {
  const moduleURI = Services.catMan.getCategoryEntry(
    "zoar-component-registration",
    "zoar-startup"
  );
  Assert.equal(
    moduleURI,
    "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs",
    "The native manifest registers the Zoar module URI"
  );

  const { ZoarStartup } = ChromeUtils.importESModule(moduleURI);
  Assert.deepEqual(
    ZoarStartup,
    { id: "zoar-startup", version: 1 },
    "The module exports the versioned Zoar registration contract"
  );
  Assert.ok(Object.isFrozen(ZoarStartup), "The contract is read-only");
});

add_task(async function test_zoar_chrome_resource() {
  const { NetUtil } = ChromeUtils.importESModule(
    "resource://gre/modules/NetUtil.sys.mjs"
  );
  const uri = Services.io.newURI("chrome://browser/content/zoar/tokens.css");
  const registry = Cc["@mozilla.org/chrome/chrome-registry;1"].getService(
    Ci.nsIChromeRegistry
  );
  Assert.ok(
    registry
      .convertChromeURL(uri)
      .spec.endsWith("/content/browser/zoar/tokens.css"),
    "The chrome registry resolves the stylesheet to the Zoar resource"
  );

  const [stream, status] = await new Promise(resolve => {
    NetUtil.asyncFetch({ uri, loadUsingSystemPrincipal: true }, (...result) => {
      resolve(result);
    });
  });
  Assert.equal(status, Cr.NS_OK, "The packaged stylesheet can be read");
  const css = NetUtil.readInputStreamToString(stream, stream.available());
  stream.close();
  Assert.ok(
    css.includes("--zoar-space-unit: 4px"),
    "The registered CSS ships the token"
  );
});
