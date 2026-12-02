# Private deal preparation

The admin queue, explicit create screen and private editor use the existing deal preparation client. DealPreparationsPage.jsx scopes the editor to the signed-in actor, active company and route. PreparationQueue.jsx pages the private queue, NewPreparation.jsx binds the project to its issuer, and PreparationEditor.jsx serializes revision saves and presents recovery. The registered route lives in adminDealPreparations.jsx.

PreparationSections.jsx draws typed fields, evidence and history. preparationModel.js handles draft shape and recovery decisions. preparationReads.js adapts the private API; preparationUi.jsx and useDraftFlight.js handle the shared presentation and operation lifetime. Investor preview, review and release remain deferred as recorded in D5460.
