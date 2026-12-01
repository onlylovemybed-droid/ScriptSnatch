import Stripe from "stripe"

// Stripe is optional: leave STRIPE_SECRET_KEY empty to run without payments (demo mode).
export const stripeEnabled = Boolean(process.env.STRIPE_SECRET_KEY);

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_placeholder", {
    apiVersion: "2023-10-16",
    typescript: true
})

export const getStripeSession = async({priceId, domianUrl, customerId}:{
    priceId: string,
    domianUrl: string,
    customerId: string
}) => {
    const session = await stripe.checkout.sessions.create({
        customer: customerId,
        mode: 'subscription',
        billing_address_collection: 'auto',
        line_items: [{price: priceId, quantity: 1}],
        payment_method_types: ['card'],
        customer_update: {
            address: "auto",
            name: "auto",
        },
        success_url: `${domianUrl}/payment/success`,
        cancel_url: `${domianUrl}/payment/cancelled`,
    });

    return session.url as string;
};