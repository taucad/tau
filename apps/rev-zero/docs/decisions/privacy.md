# Decisions: privacy

## D173: Nothing goes to an outside AI before the person has allowed it. The question comes with the first request or conversation, names who receives what, and a yes covers only the companies it named

Apple asks for explicit permission and for the names (App Review 5.1.2). A question at the first start would come before anyone knows what it is for. What can be done on the device needs no permission, so a quick change still works without it. The company is the one that runs the model, as Tau's own list says, not the one that made it. The question names every company in that list, so most people see it once. When the list gains a company, Auto passes over it until the person allows it, and picking one of its models asks. A model whose company is unknown gets nothing. Settings, under Privacy, has a switch for each company.

The rule is in the core (`protocol/consent.rs`) and proved: nothing goes to a company that has no name or was not allowed, one that was allowed is never asked about again, and once the person allowed any company, what Auto takes goes without a question. The words are there too (`consent.rs`), so every platform asks the same.

## D174: Every answer can be reported, from the menu under a long hold and from About in Settings. It opens a mail to Tau with the answer in it, which the person reads and sends

Apple asks for a way to report what an AI made (App Review 1.2). Nothing leaves the device unless the person sends the mail, so it keeps what the privacy page says. The mail names the model too, where it is known (D188).

It was a button under the newest answer at first. The owner chose the menu, which clears the conversation and reaches older answers. A menu under a hold is easy to miss, so About has a row for it that a reviewer can find.
