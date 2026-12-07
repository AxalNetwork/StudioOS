| Grow v2 Publishing and Corrections | founder | Each connector page's Publishing section: switch a place on or off for one venture, edit its daily cap (1 to 10), refresh places, and the Publish to… sheet's Turn on round trip (PUB13–PUB19). Correcting a sent update (GR-51–GR-57) is not built | `/account/connectors/:key#publishing` (`ConnectorPage.jsx` → `PublishingSection.jsx`, `publishingModel.js`, D9796); the sheet side in `PublishSheet.jsx`, `PublishEntry.jsx` | {backend} | UPGRADE | D9086 canvas, D9796 build (#9796). Who turned a place on, posts today and last refreshed say Not recorded until the Worker sends them (#9798); X is drawn as Not recorded (#8818); the rail is not drawn; GR-51–GR-57 wait for their own issue. |

backend:
- `GET /api/publish/destinations`
- `POST /api/publish/destinations/refresh/:uid` (`publish.ts`)
- `PUT /api/publish/destinations/:uid`
