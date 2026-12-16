# Email Your MP

## Contact details for every MP campaign

Use POST /api/send-mp-email for every new or reactivated campaign. The server adds
the contact block after the editable letter and sets Reply-To to the same userEmail.
This applies to Defund the BBC, Stand Up 4 Brexit, No2EU, Back Our Troops and all
other campaigns without a per-campaign switch. Do not add a second footer to a template.

Launch and reactivation checklist:

1. Send to, subject, body, userEmail, userName, postcode and constituency. Use a
   distinct page identifier for reporting. Pass the lookup results as structured
   fields even if the supporter edits the letter.
2. Make clear before submission that the MP receives the contact details for a reply.
3. Run npm test. In a controlled test inbox, check the received message for one
   contact block, confirm Reply addresses the supporter, and compare the logged body.
   Never send a test to a real MP.

Legacy forms can omit optional values. The sender uses the recipient's unique entry
in the bundled MP directory for a missing constituency, and recognises a postcode
in the standard opening or final line. Missing details are omitted. The webhook
records the final message including the contact block, so treat it as personal data.

For reporting, use standup4brexit and no2eu as the page values on the respective
forms. The sender corrects their legacy backourtroops labels using the browser
origin or referrer and preserves the -test suffix. Origin is not authentication.
